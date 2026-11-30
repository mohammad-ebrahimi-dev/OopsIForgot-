const palette=['#3f6f8f','#52765f','#72658d','#a46a43','#a46078','#8e4e57'];
const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

export function occasionColor(identity:string):string {
  let hash=0; for(const char of identity) hash=(Math.imul(hash,31)+char.codePointAt(0)!)>>>0;
  return palette[hash%palette.length];
}

export function renderEmail(options:{title:string;text:string;date?:string;color:string}):string {
  const color=/^#[0-9a-f]{6}$/i.test(options.color)?options.color:palette[0];
  const title=escapeHtml(options.title), date=options.date ? escapeHtml(options.date) : '';
  const text=escapeHtml(options.text).replace(/\r\n|\r|\n/g,'<br>');
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body dir="rtl" style="margin:0;padding:0;background-color:#ffffff;color:#252525;font-family:Tahoma,Arial,sans-serif;"><table role="presentation" dir="rtl" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;background-color:#ffffff;"><tr><td align="center" style="padding:32px 16px;"><table role="presentation" dir="rtl" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;max-width:560px;text-align:right;"><tr><td style="font-family:Tahoma,Arial,sans-serif;font-size:12px;color:#707070;padding-bottom:20px;border-bottom:2px solid ${color};">آخ یادم رفت!</td></tr><tr><td style="font-family:Tahoma,Arial,sans-serif;padding:28px 0 0;"><h1 style="margin:0;color:${color};font-size:23px;line-height:1.7;font-weight:bold;">${title}</h1>${date ? `<p style="margin:12px 0 0;color:#666666;font-size:13px;line-height:1.8;">${date}</p>` : ''}</td></tr><tr><td style="font-family:Tahoma,Arial,sans-serif;padding:22px 0 28px;font-size:15px;line-height:2;color:#333333;overflow-wrap:break-word;">${text}</td></tr><tr><td style="font-family:Tahoma,Arial,sans-serif;border-top:1px solid #eeeeee;padding-top:18px;font-size:12px;color:#777777;">آخ یادم رفت!</td></tr></table></td></tr></table></body></html>`;
}
