// Renders docs/social-preview.png (1280x640) from a small HTML page with the app's own palette. System fonts only.
import { chromium } from '@playwright/test';

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;width:1280px;height:640px;background:#f6f1e6;color:#1d1a15;font:28px/1.4 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;gap:80px}
  .tag{width:360px;background:#fffcf4;border:4px solid #1d1a15;border-radius:20px 20px 44px 44px;padding:90px 36px 40px;position:relative}
  .tag:before{content:"";position:absolute;top:26px;left:50%;margin-left:-18px;width:36px;height:36px;border-radius:50%;background:#f6f1e6;border:4px solid #1d1a15}
  .s{font-size:20px;letter-spacing:.1em;text-transform:uppercase;color:#554e41;margin:0}
  .n{font:700 34px "Iowan Old Style","Palatino Linotype",Georgia,serif;margin:4px 0 18px}
  .f{font-size:26px;margin:0 0 20px}
  .p{border-top:3px dashed #85795f;padding-top:20px;font:700 76px/1 "Iowan Old Style","Palatino Linotype",Georgia,serif}
  .p small{font:700 30px system-ui;color:#554e41;letter-spacing:.06em;margin-right:8px}
  h1{font:700 84px/1.05 "Iowan Old Style","Palatino Linotype",Georgia,serif;margin:0 0 24px}
  p.l{font-size:32px;color:#554e41;margin:0 0 28px;max-width:560px}
  .b{display:inline-block;background:#a4400b;color:#fff;font-weight:700;padding:14px 28px;border-radius:10px;font-size:28px}
</style></head><body>
  <div class="tag"><p class="s">Seller</p><p class="n">Zuri Leather (demo)</p><p class="f">Black leather sandals</p><div class="p"><small>KES</small>1,500</div></div>
  <div><h1>Pay Link</h1><p class="l">Payment links and QR codes for social sellers. The buyer approves an M-Pesa prompt. No screenshots.</p><span class="b">Demo, mock payment service</span></div>
</body></html>`;

const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined,
});
const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await page.setContent(html);
await page.screenshot({ path: 'docs/social-preview.png' });
await browser.close();
console.log('Saved docs/social-preview.png');
