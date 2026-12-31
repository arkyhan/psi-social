'use strict';

/* Assinatura e template institucional dos e-mails automáticos (v87).
   Um único lugar para a identidade do remetente administrativo: assim,
   relatórios/faturas de empresas e os demais e-mails do sistema saem
   com a mesma assinatura, sem duplicar HTML em cada fluxo. */

const EMAIL_SIGNATURE = Object.freeze({
  name: 'Willian Augusto',
  role: 'Administração',
  company: 'PSI Social',
  descriptor: 'Clínica de psicologia online',
  email: 'administrativo@psisocialonline.com.br',
  siteLabel: 'psisocialonline.com.br',
  siteUrl: 'https://psisocialonline.com.br',
  whatsappLabel: '+55 31 98396-9223',
  whatsappUrl: 'https://wa.me/5531983969223',
  instagramLabel: '@psisocial.online',
  instagramUrl: 'https://www.instagram.com/psisocial.online/',
  psychologist: 'Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168',
});

const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const cleanLines = (lines) => (Array.isArray(lines) ? lines : [lines])
  .map((line) => String(line ?? '').trim())
  .filter(Boolean);

function emailSignatureText() {
  const s = EMAIL_SIGNATURE;
  return [
    '--',
    s.name,
    `${s.role} · ${s.company}`,
    s.descriptor,
    `E-mail: ${s.email}`,
    `Site: ${s.siteUrl}`,
    `WhatsApp: ${s.whatsappLabel}`,
    `Instagram: ${s.instagramLabel} (${s.instagramUrl})`,
  ].join('\n');
}

function emailSignatureHtml() {
  const s = EMAIL_SIGNATURE;
  const linkStyle = 'color:#0b5f59;text-decoration:none;font-weight:600';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:28px 0 0">
    <tr>
      <td style="width:58px;vertical-align:top;padding:0 14px 0 0">
        <div aria-hidden="true" style="width:52px;height:52px;line-height:52px;text-align:center;border-radius:14px;background:#0b3b4a;color:#ffffff;font-family:Georgia,'Times New Roman',serif;font-size:30px;font-weight:700">Ψ</div>
      </td>
      <td style="vertical-align:top;border-left:3px solid #e3a9c1;padding:1px 0 1px 14px">
        <div style="font-size:17px;line-height:1.25;font-weight:700;color:#17324a">${escHtml(s.name)}</div>
        <div style="font-size:13px;line-height:1.45;color:#5b7186">${escHtml(s.role)} · <strong style="color:#17324a">${escHtml(s.company)}</strong><br>${escHtml(s.descriptor)}</div>
        <div style="font-size:13px;line-height:1.65;color:#40566b;margin-top:7px">
          <a href="mailto:${escHtml(s.email)}" style="${linkStyle}">${escHtml(s.email)}</a><br>
          <a href="${escHtml(s.siteUrl)}" style="${linkStyle}">${escHtml(s.siteLabel)}</a>
          <span style="color:#9db0c0"> · </span>
          <a href="${escHtml(s.whatsappUrl)}" style="${linkStyle}">WhatsApp ${escHtml(s.whatsappLabel)}</a><br>
          <a href="${escHtml(s.instagramUrl)}" style="${linkStyle}">Instagram ${escHtml(s.instagramLabel)}</a>
        </div>
      </td>
    </tr>
  </table>`;
}

function normalizeTable(table) {
  if (!table || !Array.isArray(table.headers) || !Array.isArray(table.rows)) return null;
  const headers = table.headers.map((h) => String(h ?? '').trim()).filter(Boolean);
  if (!headers.length) return null;
  const rows = table.rows
    .filter((row) => Array.isArray(row))
    .map((row) => headers.map((_, i) => String(row[i] ?? '').trim()));
  const footer = Array.isArray(table.footer)
    ? headers.map((_, i) => String(table.footer[i] ?? '').trim())
    : null;
  return { headers, rows, footer: footer && footer.some(Boolean) ? footer : null };
}

function tableText(table) {
  if (!table) return '';
  const lines = [table.headers.join(' · ')];
  for (const row of table.rows) lines.push(row.join(' · '));
  if (table.footer) lines.push(table.footer.join(' · '));
  return lines.join('\n');
}

function tableHtml(table) {
  if (!table) return '';
  const align = (i) => (i === 0 ? 'left' : 'right');
  const head = table.headers.map((h, i) => `<th scope="col" style="padding:10px 12px;text-align:${align(i)};font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#ffffff;background:#0b3b4a;border-bottom:2px solid #e3a9c1">${escHtml(h)}</th>`).join('');
  const body = table.rows.length
    ? table.rows.map((row, r) => `<tr>${row.map((cell, i) => `<td style="padding:9px 12px;text-align:${align(i)};font-size:14px;color:#243b52;background:${r % 2 ? '#f7f4ec' : '#ffffff'};border-bottom:1px solid #e3e9ee">${escHtml(cell)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${table.headers.length}" style="padding:12px;text-align:center;font-size:14px;color:#5b7186;background:#ffffff;border-bottom:1px solid #e3e9ee">Nenhum registro no período.</td></tr>`;
  const foot = table.footer
    ? `<tfoot><tr>${table.footer.map((cell, i) => `<td style="padding:11px 12px;text-align:${align(i)};font-size:14px;font-weight:700;color:#17324a;background:#eef5f3;border-top:2px solid #0f766e">${escHtml(cell)}</td>`).join('')}</tr></tfoot>`
    : '';
  return `<table role="table" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;border-spacing:0;margin:18px 0;border:1px solid #d8e2ea;border-radius:12px;overflow:hidden">
    <thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}
  </table>`;
}

/**
 * Template único dos e-mails do sistema.
 * options: { appUrl, ctaUrl, ctaLabel, table: {headers, rows, footer} }
 * A assinatura administrativa entra em todos; a identificação da
 * psicóloga/CRP continua no rodapé de conformidade.
 */
function emailTemplate(title, lines, options = {}) {
  const s = EMAIL_SIGNATURE;
  const bodyLines = cleanLines(lines);
  const table = normalizeTable(options.table);
  const ctaUrl = String(options.ctaUrl || options.appUrl || s.siteUrl);
  const ctaLabel = String(options.ctaLabel || 'Acessar a PSI Social');

  const textParts = [String(title || s.company), '', ...bodyLines];
  if (table) textParts.push('', tableText(table));
  textParts.push(
    '',
    `${ctaLabel}: ${ctaUrl}`,
    '',
    emailSignatureText(),
    '',
    `Atendimento com ${s.psychologist}.`,
    'Este é um e-mail automático. Não envie anotações clínicas ou informações sensíveis por e-mail.',
  );
  const text = textParts.join('\n');

  const paragraphs = bodyLines
    .map((line) => `<p style="margin:0 0 14px">${escHtml(line).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f1e9;color:#17324a;font-family:Arial,Helvetica,sans-serif">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">${escHtml(title)} — PSI Social</div>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background:#f4f1e9">
    <tr><td align="center" style="padding:28px 14px">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;border-collapse:separate;border-spacing:0;background:#ffffff;border:1px solid #e0e7ed;border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(23,50,74,.08)">
        <tr><td style="padding:22px 30px 18px;background:#0b3b4a;border-bottom:3px solid #c8a45d">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>
            <td style="width:46px;vertical-align:middle"><div aria-hidden="true" style="width:42px;height:42px;line-height:42px;text-align:center;border-radius:11px;background:#ffffff;color:#0b3b4a;font-family:Georgia,'Times New Roman',serif;font-size:25px;font-weight:700">Ψ</div></td>
            <td style="vertical-align:middle;padding-left:12px">
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:1.1;font-weight:700;color:#ffffff">PSI Social</div>
              <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#cfe0e7;margin-top:3px">Psicologia online</div>
            </td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:30px;font-size:16px;line-height:1.6;color:#243b52">
          <h1 style="margin:0 0 18px;font-family:Georgia,'Times New Roman',serif;font-size:27px;line-height:1.2;color:#17324a">${escHtml(title)}</h1>
          ${paragraphs}
          ${tableHtml(table)}
          <p style="margin:24px 0 0"><a href="${escHtml(ctaUrl)}" style="display:inline-block;background:#0f766e;color:#ffffff;padding:12px 21px;border-radius:999px;text-decoration:none;font-weight:700">${escHtml(ctaLabel)}</a></p>
          ${emailSignatureHtml()}
        </td></tr>
        <tr><td style="padding:18px 30px 24px;background:#f8fafb;border-top:1px solid #e3e9ee;font-size:12.5px;line-height:1.55;color:#64798c">
          Atendimento com ${escHtml(s.psychologist)}.<br>
          E-mail automático. Não envie anotações clínicas ou informações sensíveis por e-mail.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  return { text, html };
}

module.exports = {
  EMAIL_SIGNATURE,
  emailSignatureText,
  emailSignatureHtml,
  emailTemplate,
};
