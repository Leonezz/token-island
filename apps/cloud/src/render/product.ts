import { CLOUD_VERSION } from '../version.js';
import { escapeHtml, githubIcon, GITHUB_REPO_URL as repo } from './pages.js';

export const OFFICIAL_ORIGIN = 'https://tokens.zhuwenq.cc';
const home = OFFICIAL_ORIGIN + '/';
const chinese = home + 'zh/';
const dmg = `${repo}/releases/download/v${CLOUD_VERSION}/TokenIsland-${CLOUD_VERSION}-universal.dmg`;
const alternatives = [
  ['en', home],
  ['zh-Hans', chinese],
  ['x-default', home],
] as const;

export const productRobots = `User-agent: *
Disallow: /
Allow: /$
Allow: /zh/$
Allow: /landing/
Allow: /favicon.ico$
Allow: /sitemap.xml$

Sitemap: ${home}sitemap.xml
`;

export const productSitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${[home, chinese].map(url => `  <url>
    <loc>${url}</loc>
${alternatives.map(([lang, href]) => `    <xhtml:link rel="alternate" hreflang="${lang}" href="${href}" />`).join('\n')}
  </url>`).join('\n')}
</urlset>
`;

const paths = {
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  down: 'M12 4v16m-7-7 7 7 7-7',
  up: 'm6 15 6-6 6 6',
  link: 'M6 18 18 6M7 6h11v11',
  language: 'M3 5h12M9 3v2M5 8c1 4 4 6 7 7M13 5c-1 6-4 10-10 12m10 4 4-11 4 11m-6.8-3h5.6',
  copy: 'M9 8h10a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1H10a2 2 0 0 1-2-2V9a1 1 0 0 1 1-1Zm7-4V3H4a1 1 0 0 0-1 1v12h1',
  wave: 'M3 10v4m4-9v14m5-17v20m5-16v12m4-9v6',
  shield: 'm12 2 8 3v7c0 4-4 8-8 10-4-2-8-6-8-10V5l8-3Zm-4 10 3 3 5-6',
  cursor: 'm4 3 6 17 2-7 7-2-15-8Zm9 11 6 7M15 3l-1 2M20 6l-2 1',
};

function icon(name: keyof typeof paths, size = 18): string {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}

const apple = `<svg aria-hidden="true" width="21" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M17.37 12.56c-.02-2.65 2.16-3.94 2.25-4-1.24-1.81-3.17-2.06-3.85-2.08-1.62-.17-3.18.96-4.01.96-.85 0-2.12-.94-3.49-.91a5.16 5.16 0 0 0-4.39 2.68c-1.91 3.3-.49 8.16 1.35 10.83.91 1.3 1.96 2.75 3.34 2.7 1.34-.06 1.85-.87 3.46-.87 1.61 0 2.07.87 3.47.84 1.45-.02 2.36-1.3 3.24-2.62a10.7 10.7 0 0 0 1.48-3.04c-.04-.02-2.83-1.08-2.85-4.49ZM14.73 4.76c.74-.91 1.24-2.14 1.1-3.4-1.07.04-2.41.74-3.19 1.65-.69.78-1.29 2.06-1.13 3.26 1.2.09 2.45-.61 3.22-1.51Z"/></svg>`;
const mark = '<img src="/landing/icon.png" width="36" height="36" alt="">';

type Translate = (english: string, chinese: string) => string;

// The interactive display is an enhancement. Without JavaScript the native app
// snapshot, installation instructions and download are still usable.
function preview(t: Translate): string {
  const tabs = [
    ['models', t('Models', '模型')],
    ['agents', t('Agent Apps', '应用')],
    ['projects', t('Projects', '项目')],
    ['quotas', t('Quotas', '配额')],
  ];
  return `<section class="display" aria-label="${t('Interactive Token Island preview with sample data', 'Token Island 交互演示，使用示例数据')}">
    <noscript><figure><img src="/landing/preview.png" width="612" height="600" alt="${t('The Mac widget with a 14-day token chart and model breakdown', 'Mac 灵动岛中的 14 天用量图与模型明细')}"><figcaption>${t('Sample data', '示例数据')}</figcaption></figure></noscript>
    <div class="demo" id="demo" hidden>
      <button type="button" class="notch" aria-expanded="true" aria-controls="screen">
        ${mark}<strong>Token Island</strong><span class="signal">${icon('wave', 16)} ${t('Sample', '示例数据')}</span>
        <span class="collapse">${t('Collapse', '收起')}</span>${icon('up', 16)}
      </button>
      <div class="screen" id="screen">
        <div class="totals" role="status" aria-atomic="true">
          <div><span id="day-label"></span><div><strong id="total"></strong> <small id="full"></small></div></div>
          <div class="cost"><span>${t('Est.', '预估')} <b id="cost"></b></span><span id="delta"></span></div>
        </div>
        <div class="meter" aria-hidden="true"><i></i><i></i><i></i></div>
        <div class="legend">
          <span>${t('In', '输入')} <b></b></span><span>${t('Cache', '缓存读取')} <b></b></span><span>${t('Out', '输出')} <b></b></span>
        </div>
        <div class="plot">
          <div><strong>${t('14-Day Activity', '近 14 天用量')}</strong><span id="reading"></span></div>
          <div id="bars" role="group" aria-label="${t('Choose a date to see its usage', '选择日期查看用量')}"></div>
          <div class="axis"><span id="first"></span><span>${t('Select a bar to inspect a day', '点击柱形查看当天明细')}</span><select id="dates" aria-label="${t('Select a date', '选择日期')}"></select><span>${t('Today', '今天')}</span></div>
        </div>
        <div role="tablist" aria-label="${t('Usage breakdown', '用量维度')}">
          ${tabs.map(([id, label], i) => `<button role="tab" type="button" id="${id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" aria-controls="rows">${label}</button>`).join('')}
        </div>
        <div role="tabpanel" id="rows" tabindex="0" aria-labelledby="models"></div>
        <div class="hint">${icon('cursor', 15)} <span>${t('Try a tab or expand a row', '切换维度或展开任意一行')}</span><span id="turns"></span></div>
      </div>
    </div>
    <button class="reopen" type="button" aria-controls="screen" hidden>${icon('cursor')} ${t('Open the notch to explore sample data', '点开灵动岛，体验示例数据')}</button>
  </section>`;
}

function setup(t: Translate): string {
  return `<section id="setup" class="section wrap split">
    <div>
      <span class="kicker">${t('01 / Setup', '01 / 开始使用')}</span>
      <h2>${t('Your first token count', '第一次查看用量')}</h2>
      <p>${t('Start in Local mode. You can check usage without a cloud account or an API key.', '保留默认的 Local 模式，不用登录，也不用提供 API 密钥。')}</p>
      <p><a class="text-link" href="${repo}/releases/latest">${t('See the latest release', '查看最新版本')} ${icon('link', 16)}</a></p>
    </div>
    <ol class="steps">
      <li><h3>${t('Check your Mac', '检查运行环境')}</h3>
        <p>${t('Use macOS 13 or later. We recommend Node.js 22.15 or newer for the local collector. Run', '需要 macOS 13 或更高版本。本地采集器推荐使用 Node.js 22.15 或更新版本。在终端运行')} <code>node -v</code>${t(' in Terminal. If you need Node.js, install it with Homebrew.', ' 查看版本。没有安装的话，可以用 Homebrew 安装。')}</p>
        <div class="command"><code id="brew">brew install node</code><button type="button" data-copy="brew" hidden>${icon('copy', 15)} <span>${t('Copy', '复制')}</span></button></div>
      </li>
      <li><h3>${t('Drag Token Island into Applications', '将 Token Island 拖入「应用程序」')}</h3>
        <p>${t('Open the', '打开')} <a href="${dmg}">${t('universal DMG', '通用版 DMG')}</a>${t(', move the app, then launch it. The built-in collector starts automatically and looks back 30 days by default.', '，拖入后启动应用。内置采集器会自动运行，默认读取最近 30 天的记录。')}</p>
      </li>
      <li><h3>${t('Move the pointer to the notch', '把鼠标移到屏幕顶部的灵动岛')}</h3>
        <p>${t('Click to pin the panel. Pick a day, then expand a model, app or project to see what went into the total. For a larger view, choose', '点一下固定面板。选中某一天，再展开模型、应用或项目，就能看到对应的 Token 明细。想看大图，可在')} <strong>Preferences</strong> (⌘,) → <strong>Open Local Dashboard</strong>${t('.', ' 打开本地看板。')}</p>
      </li>
    </ol>
  </section>`;
}

function embeds(t: Translate): string {
  const styles = [
    ['tokens', t('Badge', '徽章'), '123', '24'],
    ['chart-heatmap', t('Heatmap', '热力图'), '840', '190'],
    ['card', t('Profile card', '名片'), '520', '240'],
  ] as const;
  return `<section id="readme" class="section wrap split">
    <div>
      <span class="kicker">${t('02 / Optional sync', '02 / 可选同步')}</span>
      <h2>${t('Put a badge in your README', '把用量放进 README')}</h2>
      <p>${t('In Preferences, set', '打开 Preferences，将')} <strong>Cloud Server URL</strong> ${t('to', '设为')} <code>${OFFICIAL_ORIGIN}</code>${t(', then choose', '，再点')} <strong>Sign in with GitHub</strong>${t('. Use the username shown in Preferences after signing in.', '。用登录后显示的用户名生成 Markdown。')}</p>
      <aside>
        ${icon('shield', 20)}
        <div><strong>${t('Signing in enables sync. New profiles are public by default.', '登录会开启同步。新账号默认公开。')}</strong>
        <p>${t('Daily summaries include model and project names. Stay signed out for local use, or review', '每日汇总包含模型和项目名称。只在本机使用时请保持未登录。需要分享时，先了解')} <a href="#visibility">${t('visibility options', '可见性设置')}</a>${t(' before sharing.', '。')}</p></div>
      </aside>
    </div>
    <div class="builder">
      <fieldset id="formats" hidden>
        <legend class="sr">${t('README image type', 'README 图片类型')}</legend>
        ${styles.map(([id, label], i) => `<label><input type="radio" name="format" value="${id}" ${i === 0 ? 'checked' : ''}><span>${label}</span></label>`).join('')}
      </fieldset>
      <figure>
        ${styles.map(([id, label, width, height], i) => `<img src="/landing/${id}.svg" loading="lazy" width="${width}" height="${height}" alt="${t('Example', '示例')} · ${label}" ${i ? 'hidden' : ''}>`).join('')}
        <figcaption>${t('Sample data · no profile lookup', '示例数据 · 不查询个人账号')}</figcaption>
      </figure>
      <div class="builder-controls" hidden>
        <label for="handle">${t('Token Island username', 'Token Island 用户名')}</label>
        <div class="input"><span aria-hidden="true">@</span><input id="handle" name="handle" placeholder="your-name" autocapitalize="none" autocomplete="off" spellcheck="false" aria-describedby="feedback"></div>
        <span id="feedback" role="status"></span>
        <code class="snippet" id="markdown"></code>
        <button class="button secondary" type="button" data-copy="markdown" disabled>${icon('copy', 16)} <span>${t('Copy Markdown', '复制 Markdown')}</span></button>
      </div>
      <noscript>${t('To get the Markdown, open your public dashboard and choose Embed.', '打开公开看板的 Embed 区域即可复制 Markdown。')}</noscript>
    </div>
  </section>`;
}

function faq(t: Translate): string {
  const questions = [
    ['supported-agents',
      t('Which coding agents are supported?', '支持哪些编程助手？'),
      t('Token Island reads local usage records from Claude Code, OpenAI Codex, OpenCode, DeepSeek Harness and Google Antigravity. It also looks for isolated histories from Orca and for Antigravity sessions in T3 Code. Those count toward the underlying agent. For complete DeepSeek Harness logs, install zstd with <code>brew install zstd</code>.',
        '支持 Claude Code、OpenAI Codex、OpenCode、DeepSeek Harness 和 Google Antigravity。还会识别 Orca 的独立会话目录，以及 T3 Code 中的 Antigravity 历史，按底层编程助手合并统计。使用 DeepSeek Harness 时，请运行 <code>brew install zstd</code>，以完整读取多帧日志。')],
    ['price',
      t('How is the cost estimated?', '预估费用怎么算？'),
      t('The app uses published token prices for known models. A subscription, a custom rate or an unpriced model can make the estimate differ from your bill. The total includes input, output, cache reads and cache writes. The three-color bar shows input, cache reads and output.',
        '应用按已知模型的公开单价估算费用。订阅套餐、特殊费率和缺少价格的模型都会影响估算，实际费用以服务商账单为准。Token 总数包含输入、输出、缓存读取和写入，三色条展示输入、缓存读取和输出。')],
    ['data',
      t('What leaves my Mac?', '哪些数据会离开 Mac？'),
      t('Without cloud sync, the collector reads and summarizes usage locally. Signing in with GitHub enables sync of daily totals, model and project names, device information and time zone. Project names may include a repository owner and name or a directory name. Raw session logs, prompts and full local paths stay on your Mac.',
        '关闭云同步时，用量在本机读取和汇总。用 GitHub 登录后，会同步每日用量、模型与项目名称、设备信息和时区。项目名可能包含仓库所有者、仓库名称或末级目录名。原始会话日志、提示词和完整本地路径留在 Mac 上。')],
    ['visibility',
      t('Who can see my dashboard and badges?', '谁能看到我的看板和徽章？'),
      t('In Preferences, Public (the default for new accounts) shares your dashboard, public stats and SVGs. Unlisted restricts the dashboard and stats to you, while anyone with an SVG link can view it. Private restricts all three to you. To embed a badge, choose Public or Unlisted.',
        '在 Preferences 里，Public（新账号默认）公开看板、用量数据和 SVG。Unlisted 只允许本人查看看板和数据接口，拿到 SVG 链接的人仍可查看图片。Private 全部仅本人可见。在 README 中使用徽章需选择 Public 或 Unlisted。')],
    ['hosting',
      t('Can I use my own server?', '可以自己部署吗？'),
      t('Yes. For multi-device summaries or README images, deploy', '可以。多台 Mac 汇总用量或生成 README 图片时，可以部署') +
      ` <a href="${repo}/blob/main/apps/cloud/DEPLOY-CLOUDFLARE.md">Cloudflare Workers + D1</a> ${t('or', '或')} <a href="${repo}/blob/main/apps/cloud/DEPLOY.md">Node + SQLite</a>` +
      t('. Point Cloud Server URL at that server and use the embed code from your own dashboard.', '。把 Cloud Server URL 设为自己的服务器地址，再从自己的看板复制嵌入代码。')],
  ];
  return `<section id="faq" class="section wrap split">
    <div><span class="kicker">03 / FAQ</span><h2>${t('Common questions', '常见问题')}</h2></div>
    <div class="answers">${questions.map(([id, q, a]) => `<details id="${id}"><summary>${q}</summary><p>${a}</p></details>`).join('\n')}</div>
  </section>`;
}

/** Deliberately independent of D1, the demo user and all request-supplied strings. */
export function productPage(zh: boolean, indexable: boolean): string {
  const t: Translate = (en, cn) => zh ? cn : en;
  const lang = t('en', 'zh-Hans');
  const url = t(home, chinese);
  const title = t('Token Island — AI token usage tracker for macOS', 'Token Island — Mac 灵动岛里的 AI 编程助手用量统计');
  const description = t(
    'Track Claude Code, Codex and more in your Mac’s notch. Explore 14 days of token usage and estimated costs by model, app and project. Local by default, open source.',
    '在 Mac 灵动岛上查看 Claude Code、Codex 等编程助手的 Token 用量和预估费用。回看 14 天趋势，按模型、应用、项目查看明细。默认本地运行，开源免费，可选同步到 GitHub README 徽章。',
  );
  const source = {
    '@context': 'https://schema.org', '@type': 'SoftwareSourceCode',
    name: 'Token Island', description, url, inLanguage: lang, codeRepository: repo,
    programmingLanguage: ['Swift', 'TypeScript'], runtimePlatform: 'macOS 13+',
    license: repo + '/blob/main/LICENSE', version: CLOUD_VERSION,
  };
  const brand = `<a class="brand" href="${t('/', '/zh/')}">${mark}Token Island</a>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#080e1b">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
${indexable && !zh ? '<meta name="google-site-verification" content="JestxvuHQvaaCAan17reXWjuHr2GiyZAx4kqCk-JRWo" />' : ''}
<link rel="canonical" href="${url}">
${alternatives.map(([code, href]) => `<link rel="alternate" hreflang="${code}" href="${href}">`).join('\n')}
<meta property="og:type" content="website">
<meta property="og:site_name" content="Token Island">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${url}">
<meta property="og:locale" content="${t('en_US', 'zh_CN')}">
<meta property="og:image" content="${home}landing/island.png">
<meta property="og:image:alt" content="${t('Token Island lighthouse at dusk', '暮色中 Token Island 小岛上的灯塔')}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" href="/landing/icon.png">
<link rel="apple-touch-icon" href="/landing/icon.png">
<link rel="preload" as="image" href="/landing/island.png">
<link rel="stylesheet" href="/landing/site.css">
<script type="application/ld+json">${JSON.stringify(source).replace(/</g, '\\u003c')}</script>
<script type="module" src="/landing/site.js"></script>
</head>
<body>
<a class="skip" href="#main">${t('Skip to content', '跳到正文')}</a>
<header class="wrap">
  ${brand}
  <nav aria-label="${t('Main navigation', '主导航')}">
    <a href="#setup">${t('Setup', '安装')}</a>
    <a href="#readme">${t('README badges', 'README 徽章')}</a>
    <a href="#faq">${t('FAQ', '常见问题')}</a>
  </nav>
  <div class="links">
    <a class="lang" lang="${t('zh-Hans', 'en')}" hreflang="${t('zh-Hans', 'en')}" href="${t('/zh/', '/')}">${icon('language', 17)} ${t('中文', 'English')}</a>
    <a class="github" href="${repo}" aria-label="GitHub">${githubIcon(18)}<span>GitHub</span></a>
  </div>
</header>
<main id="main">
  <section class="hero" aria-labelledby="hero-title">
    <div class="wrap hero-inner">
      <div class="intro">
        <a class="version" href="${repo}/releases/tag/v${CLOUD_VERSION}"><span>v${CLOUD_VERSION}</span> ${t('Open source for macOS', '开源 macOS 应用')} ${icon('arrow', 14)}</a>
        <h1 id="hero-title">${t('AI token usage,', '用了多少 Token，')}<br><em>${t('in your notch.', '抬眼就知道。')}</em></h1>
        <p>${t('Track tokens and estimated costs across Claude Code, Codex and more. Your session logs stay on your Mac.', '在 Mac 灵动岛查看 Claude Code、Codex 等编程助手的用量和预估费用。会话日志留在本机。')}</p>
        <div class="actions">
          <a class="button primary" href="${dmg}">${apple} ${t('Download for Mac', '下载 Mac 版')}</a>
          <a class="button guide" href="#setup">${t('Setup guide', '安装指南')} ${icon('down', 17)}</a>
        </div>
        <p class="requirements">macOS 13+ <span>·</span> Apple silicon &amp; Intel <span>·</span> ${t('Node.js 22.15+ recommended', '推荐 Node.js 22.15+')}</p>
      </div>
      ${preview(t)}
    </div>
  </section>
  <div class="supported wrap">
    <p>${t('Works with', '支持')}</p>
    <ul>${['Claude Code', 'OpenAI Codex', 'OpenCode', 'DeepSeek Harness', 'Google Antigravity'].map(a => `<li>${a}</li>`).join('')}</ul>
  </div>
  ${setup(t)}
  ${embeds(t)}
  ${faq(t)}
</main>
<footer class="wrap">
  ${brand}
  <a href="${repo}/blob/main/LICENSE">${t('MIT license', 'MIT 许可证')}</a>
  <a href="${repo}/releases">${t('Releases', '版本记录')}</a>
  <a href="${repo}/issues">${t('Report an issue', '反馈问题')}</a>
  <a href="${repo}">GitHub ${icon('link', 14)}</a>
</footer>
</body>
</html>`;
}
