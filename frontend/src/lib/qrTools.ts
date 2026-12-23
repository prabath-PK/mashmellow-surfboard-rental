export interface QrPayload {
  url: string;
  defaultUrl?: string;
  customUrl?: string;
  heading: string;
  subtitle: string;
  shopName: string;
  svg: string;
  pngDataUrl?: string;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function buildQrWhatsAppUrl(params: {
  phone?: string;
  shopName: string;
  heading: string;
  url: string;
}): string {
  const digits = (params.phone ?? '').replace(/[^\d]/g, '');
  const message = [
    `*${params.shopName}*`,
    params.heading,
    `Fill in your surfboard rental form here:`,
    params.url,
  ].join('\n');
  const encoded = encodeURIComponent(message);
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function triggerDownload(href: string, filename: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function downloadQrOnlyPng(qr: QrPayload, filename = 'guest-qr-code.png') {
  if (qr.pngDataUrl) {
    triggerDownload(qr.pngDataUrl, filename);
    return;
  }
  const svgBlob = new Blob([qr.svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  triggerDownload(url, 'guest-qr-code.svg');
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function renderQrPosterBlob(qr: QrPayload): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 1320;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Outer poster background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle rounded border card
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(48, 48, canvas.width - 96, canvas.height - 96, 36);
  ctx.stroke();

  // Shop name eyebrow
  ctx.fillStyle = '#159A9C';
  ctx.font = '700 28px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText((qr.shopName || 'Mashmellow Surfboard Rentals').toUpperCase(), canvas.width / 2, 160);

  // Main heading
  ctx.fillStyle = '#123B50';
  ctx.font = '800 54px system-ui, -apple-system, sans-serif';
  ctx.fillText(qr.heading || 'Scan to rent a board', canvas.width / 2, 260, canvas.width - 160);

  // Framed QR container
  const boxSize = 680;
  const boxX = (canvas.width - boxSize) / 2;
  const boxY = 330;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#123B50';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxSize, boxSize, 40);
  ctx.stroke();

  // Load QR image
  const imgSrc =
    qr.pngDataUrl || `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr.svg)}`;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = imgSrc;
  });

  const qrPad = 42;
  ctx.drawImage(img, boxX + qrPad, boxY + qrPad, boxSize - qrPad * 2, boxSize - qrPad * 2);

  // Subtitle
  ctx.fillStyle = '#475569';
  ctx.font = '500 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(qr.subtitle || 'Fill in your rental form on your phone', canvas.width / 2, 1100, canvas.width - 160);

  // URL footer
  ctx.fillStyle = '#159A9C';
  ctx.font = '600 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(qr.url, canvas.width / 2, 1175, canvas.width - 160);

  return new Promise<Blob | null>((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}

export async function downloadQrPosterPng(qr: QrPayload, filename = 'guest-qr-poster.png') {
  const blob = await renderQrPosterBlob(qr);
  if (!blob) {
    downloadQrOnlyPng(qr);
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  triggerDownload(objectUrl, filename);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export function printQrPoster(qr: QrPayload) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const imgSrc = qr.pngDataUrl || '';
  const qrMarkup = imgSrc
    ? `<img src="${escapeHtml(imgSrc)}" alt="Guest QR Code" style="width:100%;height:auto;display:block;" />`
    : qr.svg;

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc) {
    iframe.remove();
    return;
  }

  doc.open();
  doc.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(qr.heading)}</title>
    <style>
      @page { margin: 18mm; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        color: #123B50;
        background: #ffffff;
      }
      .poster {
        width: 100%;
        max-width: 540px;
        border: 2px solid #cbd5e1;
        border-radius: 24px;
        padding: 40px 36px;
        text-align: center;
        box-sizing: border-box;
      }
      .shop {
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: #159A9C;
        margin: 0 0 12px;
      }
      h1 {
        font-size: 30px;
        font-weight: 800;
        margin: 0 0 24px;
        line-height: 1.15;
      }
      .frame {
        margin: 0 auto;
        width: 320px;
        max-width: 100%;
        border: 4px solid #123B50;
        border-radius: 24px;
        padding: 18px;
        box-sizing: border-box;
      }
      .sub {
        margin: 22px 0 10px;
        font-size: 16px;
        color: #475569;
      }
      .url {
        margin: 0;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        color: #159A9C;
        word-break: break-all;
      }
    </style>
  </head>
  <body>
    <div class="poster">
      <p class="shop">${escapeHtml(qr.shopName || 'Mashmellow Surfboard Rentals')}</p>
      <h1>${escapeHtml(qr.heading)}</h1>
      <div class="frame">${qrMarkup}</div>
      <p class="sub">${escapeHtml(qr.subtitle)}</p>
      <p class="url">${escapeHtml(qr.url)}</p>
    </div>
  </body>
</html>`);
  doc.close();

  const finishPrint = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => iframe.remove(), 1200);
    }
  };

  setTimeout(finishPrint, 200);
}
