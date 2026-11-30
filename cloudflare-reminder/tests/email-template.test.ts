import { describe, expect, it } from 'vitest';
import { occasionColor, renderEmail } from '../src/email-template';
import { EmailProvider } from '../src/reminders';

describe('email template',()=>{
  it('escapes dynamic content and renders a Persian RTL table layout',()=>{
    const html=renderEmail({title:'تولد <مادر>',date:'1405/01/01',text:'سلام & دوست\nروز خوب',color:'#52765f'});
    expect(html).toContain('dir="rtl"');expect(html).toContain('<table role="presentation"');
    expect(html).toContain('تولد &lt;مادر&gt;');expect(html).toContain('1405/01/01');expect(html).toContain('سلام &amp; دوست<br>روز خوب');
    expect(html).toContain('#52765f');expect(html).not.toContain('<مادر>');expect(html).not.toContain('🌸');
  });
  it('chooses a stable palette color per identity',()=>{
    expect(occasionColor('event-1')).toBe(occasionColor('event-1'));
    expect(occasionColor('event-1')).not.toBe(occasionColor('event-2'));
  });
  it('sends HTML alongside the original plain text through Resend',async()=>{
    const original=globalThis.fetch;let body:Record<string,unknown>={};
    try {globalThis.fetch=async(_url,init)=>{body=JSON.parse(String(init?.body));return Response.json({id:'message'});};
      await new EmailProvider('token').send({to:'recipient@example.test',from:'sender@example.test',subject:'یادآوری',text:'متن ساده',html:'<p>متن</p>',key:'key'});
      expect(body).toMatchObject({text:'متن ساده',html:'<p>متن</p>'});
    } finally {globalThis.fetch=original;}
  });
});
