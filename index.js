let KV_BINDING;
const banPath = [
  'login', 'admin', '__total_count',
  // static files
  'admin.html', 'login.html',
  'daisyui@5.css', 'tailwindcss@4.js',
  'qr-code-styling.js', 'zxing.js',
  'robots.txt', 'wechat.svg',
  'favicon.svg',
];

// Cookie 相关函数
function verifyAuthCookie(request, env) {
  const cookie = request.headers.get('Cookie') || '';
  const authToken = cookie.split(';').find(c => c.trim().startsWith('token='));
  if (!authToken) return false;
  return authToken.split('=')[1].trim() === env.PASSWORD;
}

function setAuthCookie(password) {
  return {
    'Set-Cookie': `token=${password}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`,
    'Content-Type': 'application/json'
  };
}

function clearAuthCookie() {
  return {
    'Set-Cookie': 'token=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    'Content-Type': 'application/json'
  };
}

// KV 操作相关函数
async function listMappings(page = 1, pageSize = 10) {
  // KV 可以返回不足 limit 条的批次，不能将批次边界当成页边界。
  // 总数与本页使用同一次遍历，不再依赖会因编辑、重复提交而漂移的计数器。
  const paths = [];
  const skip = (page - 1) * pageSize;
  let total = 0;
  let cursor;
  do {
    const batch = await KV_BINDING.list({ cursor, limit: 1000 });
    for (const { name } of batch.keys) {
      if (banPath.includes(name)) continue;
      if (total >= skip && paths.length < pageSize) paths.push(name);
      total++;
    }
    cursor = batch.list_complete ? undefined : batch.cursor;
  } while (cursor);

  const entries = await Promise.all(paths.map(async path => [
    path, await KV_BINDING.get(path, { type: 'json' })
  ]));
  return {
    mappings: Object.fromEntries(entries.filter(([, mapping]) => mapping != null)),
    total, page, pageSize, totalPages: Math.ceil(total / pageSize)
  };
}

async function createMapping(path, target, name, expiry, enabled = true, isWechat = false, qrCodeData = null) {
  if (!path || !target || typeof path !== 'string' || typeof target !== 'string') {
    throw new Error('Invalid input');
  }

  // 检查短链名是否在禁用列表中
  if (banPath.includes(path)) {
    throw new Error('该短链名已被系统保留，请使用其他名称');
  }

  if (expiry && isNaN(Date.parse(expiry))) {
    throw new Error('Invalid expiry date');
  }

  // 如果是微信二维码，必须提供二维码数据
  if (isWechat && !qrCodeData) {
    throw new Error('微信二维码必须提供原始二维码数据');
  }

  const mapping = {
    target,
    name: name || null,
    expiry: expiry || null,
    enabled: enabled,
    isWechat: isWechat,
    qrCodeData: qrCodeData
  };

  await KV_BINDING.put(path, JSON.stringify(mapping));
}

async function deleteMapping(path) {
  if (!path || typeof path !== 'string') {
    throw new Error('Invalid input');
  }

  // 检查是否在禁用列表中
  if (banPath.includes(path)) {
    throw new Error('系统保留的短链名无法删除');
  }

  await KV_BINDING.delete(path);
}

async function updateMapping(originalPath, newPath, target, name, expiry, enabled = true, isWechat = false, qrCodeData = null) {
  if (!originalPath || !newPath || !target) {
    throw new Error('Invalid input');
  }

  // 检查新短链名是否在禁用列表中
  if (banPath.includes(newPath)) {
    throw new Error('该短链名已被系统保留，请使用其他名称');
  }

  if (expiry && isNaN(Date.parse(expiry))) {
    throw new Error('Invalid expiry date');
  }

  // 如果是微信二维码，必须提供二维码数据
  if (isWechat && !qrCodeData) {
    throw new Error('微信二维码必须提供原始二维码数据');
  }

  if (originalPath !== newPath) {
    await KV_BINDING.delete(originalPath);
  }

  const mapping = {
    target,
    name: name || null,
    expiry: expiry || null,
    enabled: enabled,
    isWechat: isWechat,
    qrCodeData: qrCodeData
  };

  await KV_BINDING.put(newPath, JSON.stringify(mapping));
}

async function getExpiringMappings() {
  const mappings = {
    expiring: [],  // 2天内过期
    expired: []    // 已过期
  };
  let cursor = null;
  const twoDaysFromNow = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const now = new Date();

  do {
    const listResult = await KV_BINDING.list({ cursor, limit: 1000 });

    for (const key of listResult.keys) {
      if (banPath.includes(key.name)) continue;
      const mapping = await KV_BINDING.get(key.name, { type: "json" });
      if (mapping && mapping.expiry) {
        const expiryDate = new Date(mapping.expiry);
        const mappingInfo = {
          path: key.name,
          name: mapping.name,
          target: mapping.target,
          expiry: mapping.expiry,
          enabled: mapping.enabled,
          isWechat: mapping.isWechat
        };

        if (expiryDate < now) {
          mappings.expired.push(mappingInfo);
        } else if (expiryDate <= twoDaysFromNow) {
          mappings.expiring.push(mappingInfo);
        }
      }
    }

    cursor = listResult.cursor;
  } while (cursor);

  return mappings;
}

export default {
  async fetch(request, env) {
    KV_BINDING = env.KV_BINDING;
    const url = new URL(request.url);
    const path = url.pathname.slice(1);

    // 根目录跳转到 管理后台
    if (path === '') {
      return Response.redirect(url.origin + '/admin.html', 302);
    }

    // API 路由处理
    if (path.startsWith('api/')) {
      // 登录 API
      if (path === 'api/login' && request.method === 'POST') {
        const { password } = await request.json();
        if (password === env.PASSWORD) {
          return new Response(JSON.stringify({ success: true }), {
            headers: setAuthCookie(password)
          });
        }
        return new Response('Unauthorized', { status: 401 });
      }

      // 登出 API
      if (path === 'api/logout' && request.method === 'POST') {
        return new Response(JSON.stringify({ success: true }), {
          headers: clearAuthCookie()
        });
      }

      // 需要认证的 API
      if (!verifyAuthCookie(request, env)) {
        return new Response('Unauthorized', { status: 401 });
      }

      try {
        // 获取即将过期和已过期的映射
        if (path === 'api/expiring-mappings') {
          const result = await getExpiringMappings();
          return new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json' }
          });
        }

        // 获取映射列表
        if (path === 'api/mappings') {
          const params = new URLSearchParams(url.search);
          const page = Number(params.get('page') ?? 1);
          const pageSize = Number(params.get('pageSize') ?? 10);
          if (!Number.isSafeInteger(page) || page < 1 ||
              !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
              !Number.isSafeInteger(page * pageSize)) {
            throw new Error('Invalid input');
          }

          const result = await listMappings(page, pageSize);
          return new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json' }
          });
        }

        // 映射管理 API
        if (path === 'api/mapping') {
          // 获取单个映射
          if (request.method === 'GET') {
            const params = new URLSearchParams(url.search);
            const mappingPath = params.get('path');
            if (!mappingPath) {
              return new Response(JSON.stringify({ error: 'Missing path parameter' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' }
              });
            }

            const mapping = await KV_BINDING.get(mappingPath, { type: "json" });
            if (!mapping) {
              return new Response(JSON.stringify({ error: 'Mapping not found' }), {
                status: 404,
                headers: { 'Content-Type': 'application/json' }
              });
            }

            return new Response(JSON.stringify(mapping), {
              headers: { 'Content-Type': 'application/json' }
            });
          }

          // 创建映射
          if (request.method === 'POST') {
            const data = await request.json();
            await createMapping(data.path, data.target, data.name, data.expiry, data.enabled, data.isWechat, data.qrCodeData);
            return new Response(JSON.stringify({ success: true }), {
              headers: { 'Content-Type': 'application/json' }
            });
          }

          // 更新映射
          if (request.method === 'PUT') {
            const data = await request.json();
            await updateMapping(
              data.originalPath,
              data.path,
              data.target,
              data.name,
              data.expiry,
              data.enabled,
              data.isWechat,
              data.qrCodeData
            );
            return new Response(JSON.stringify({ success: true }), {
              headers: { 'Content-Type': 'application/json' }
            });
          }

          // 删除映射
          if (request.method === 'DELETE') {
            const { path } = await request.json();
            await deleteMapping(path);
            return new Response(JSON.stringify({ success: true }), {
              headers: { 'Content-Type': 'application/json' }
            });
          }
        }

        return new Response('Not Found', { status: 404 });
      } catch (error) {
        console.error('API operation error:', error);
        return new Response(JSON.stringify({
          error: error.message || 'Internal Server Error'
        }), {
          status: error.message === 'Invalid input' ? 400 : 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    // URL 重定向处理
    if (path) {
      try {
        const mapping = await KV_BINDING.get(path, { type: "json" });
        if (mapping) {
          // 检查是否启用
          if (!mapping.enabled) {
            return new Response('Not Found', { status: 404 });
          }

          // 检查是否过期
          if (mapping.expiry && new Date(mapping.expiry) < new Date()) {
            await KV_BINDING.delete(path);
            return new Response('Not Found', { status: 404 });
          }

          // 如果是微信二维码，返回活码页面
          if (mapping.isWechat && mapping.qrCodeData) {
            const wechatHtml = `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${mapping.name || '微信群二维码'}</title>
    <style>
        :root {
            color-scheme: light dark;
        }
        body {
            margin: 0;
            padding: 16px;
            min-height: 100vh;
            display: flex;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            background: #f7f7f7;
            box-sizing: border-box;
        }
        .container {
            margin: auto;
            padding: 24px 16px;
            width: calc(100% - 32px);
            max-width: 320px;
            text-align: center;
            background: white;
            border-radius: 12px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.06);
        }
        .wechat-icon {
            width: 32px;
            height: 32px;
            margin-bottom: 12px;
        }
        .title {
            font-size: 22px;
            font-weight: 600;
            margin: 0 0 8px;
            color: #333;
        }
        .qr-code {
            width: 100%;
            max-width: 240px;
            border-radius: 8px;
            margin: 20px 0;
        }
        .notice {
            font-size: 16px;
            color: #666;
            margin: 16px 0 0;
            line-height: 1.5;
        }
        .footer {
            font-size: 14px;
            color: #999;
            margin-top: 20px;
        }

        @media (prefers-color-scheme: dark) {
            body {
                background: #1a1a1a;
            }
            .container {
                background: #2a2a2a;
                box-shadow: 0 2px 8px rgba(0,0,0,0.2);
            }
            .title {
                color: #e0e0e0;
            }
            .notice {
                color: #aaa;
            }
            .footer {
                color: #777;
            }
            .qr-code {
                background: white;
                padding: 8px;
            }
        }
    </style>
</head>
<body>
    <div class="container">
        <img class="wechat-icon" src="wechat.svg" alt="WeChat">
        <h1 class="title">${mapping.name ? mapping.name : '微信二维码'}</h1>
        <p class="notice">请长按识别下方二维码</p>
        <img class="qr-code" src="${mapping.qrCodeData}" alt="微信群二维码">
        <p class="footer">二维码失效请联系作者更新</p>
    </div>
</body>
</html>`;
            return new Response(wechatHtml, {
              headers: {
                'Content-Type': 'text/html;charset=UTF-8',
                'Cache-Control': 'no-store'
              }
            });
          }

          // 如果不是微信二维码，执行普通重定向
          return Response.redirect(mapping.target, 302);
        }
        return new Response('Not Found', { status: 404 });
      } catch (error) {
        console.error('Redirect error:', error);
        return new Response('Internal Server Error', { status: 500 });
      }
    }
  },

  async scheduled(controller, env, ctx) {
    KV_BINDING = env.KV_BINDING;
    const result = await getExpiringMappings();

    console.log(`Cron job report: Found ${result.expired.length} expired mappings`);


    console.log(`Found ${result.expiring.length} mappings expiring in 2 days`);

  },

};