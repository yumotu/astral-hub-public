import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { build } from 'vite';
import { writeSuperagentDemoData } from './generate-superagent-demo-data.mjs';
const output = resolve(process.argv[2] || '/tmp/astral-superagent-demo');
await writeSuperagentDemoData(resolve('demo/superagent'));
const entry = resolve('web/src/.superagent-demo-build.tsx');
const result = await build({
  configFile: false,
  root: resolve('web'),
  base: './',
  logLevel: 'warn',
  plugins: [
    {
      name: 'personal-demo-inline',
      resolveId: (id) => (id === entry ? entry : undefined),
      load(id) {
        if (id === entry)
          return `import React from 'react';import {createRoot} from 'react-dom/client';import {SuperAgentCaretakerDemo} from './SuperAgentCaretaker';import {ThemeProvider} from './Theme';import './style.css';import './theme.css';import './focus-radar.css';import './superagent-caretaker.css';createRoot(document.getElementById('root')).render(<ThemeProvider><SuperAgentCaretakerDemo/></ThemeProvider>);`;
      },
    },
  ],
  build: {
    write: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    rollupOptions: {
      input: entry,
      output: { format: 'iife', name: 'AstralPersonalDemo', inlineDynamicImports: true },
    },
  },
});
const files = [result].flat().flatMap((r) => r.output);
const css = files
  .filter((f) => f.type === 'asset' && f.fileName.endsWith('.css'))
  .map((f) => String(f.source))
  .join('\n');
const js = files.find((f) => f.type === 'chunk' && f.isEntry)?.code;
if (!js || !css || files.some((f) => f.type === 'asset' && !f.fileName.endsWith('.css')))
  throw Error('Standalone Demo build has external assets or missing entry.');
const themeInit = `try{const theme=new URL(window.parent.location.href).searchParams.get('theme');if(theme==='light'||theme==='dark'){localStorage.setItem('astral.appearance',theme);localStorage.setItem('astral.appearanceMode',theme);}}catch{}`;
const html =
  '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>星屿 · DPH 周期演示</title><style>' +
  css +
  '</style></head><body><div id="root"></div><script>' +
  themeInit +
  '</script><script>' +
  js.replace(/<\/script/gi, '<\\/script') +
  '</script></body></html>';
const src = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const mobile = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>星屿 · 手机演示</title><style>:root{color-scheme:dark}body{margin:0;background:#101114}main{display:grid;place-items:center;min-height:100dvh;box-sizing:border-box;padding:12px}iframe{width:min(100%,375px);height:min(900px,calc(100dvh - 24px));display:block;border:1px solid #383a41;border-radius:20px;background:#161719}html[data-theme=light]{color-scheme:light}html[data-theme=light] body{background:#f2f3f5}html[data-theme=light] iframe{border-color:#d7d9df;background:#fff}@media(max-width:414px){main{padding:0}iframe{width:100%;height:100dvh;border:0;border-radius:0}}</style></head><body><main><iframe title="智能管家手机演示" allow="clipboard-write" srcdoc="${src}"></iframe></main><script>window.addEventListener('message',e=>{const f=document.querySelector('iframe');if(e.source===f.contentWindow&&e.data?.type==='astral-demo-theme'&&['light','dark'].includes(e.data.appearance))document.documentElement.dataset.theme=e.data.appearance;});</script></body></html>`;
await mkdir(output, { recursive: true });
await writeFile(join(output, 'superagent-cycles-desktop.html'), html);
await writeFile(join(output, 'superagent-cycles-mobile.html'), mobile);
console.log(output);
