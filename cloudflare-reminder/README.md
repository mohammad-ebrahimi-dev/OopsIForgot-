# آخ یادم رفت — نسخهٔ مستقل Cloudflare

این پوشه مستقل از پروژهٔ .NET کنار آن است و داده‌های نسخهٔ قبلی را تغییر یا منتقل نمی‌کند. رابط فارسی TypeScript به Worker متصل می‌شود؛ Worker احراز هویت، API و Cron را اجرا می‌کند و D1 اطلاعات و صف ارسال را نگه می‌دارد. پیامک در این نسخه پیاده‌سازی یا ارسال نمی‌شود. کانال ایمیل پشت رابط قابل‌تعویض است و پیاده‌سازی فعلی از API سرویس Resend استفاده می‌کند، نه Cloudflare Email Service.

## اجرای محلی

Node.js و npm لازم‌اند. در همین پوشه `npm install` و سپس `npm run build` را اجرا کنید. `wrangler.jsonc` یک شناسهٔ D1 نمونه دارد؛ برای اجرای محلی آن را با یک UUID معتبر جایگزین کنید (برای نمونه `00000000-0000-0000-0000-000000000000`) و پس از آن `npx wrangler d1 migrations apply occasion-reminders --local` و `npm run dev` را اجرا کنید. فایل `.dev.vars.example` را به `.dev.vars` کپی و مقادیر واقعی را در فایل محلی قرار دهید. اجرای محلی از `APP_ORIGIN` پیکربندی‌شده در `wrangler.jsonc` استفاده می‌کند. برای آزمون دستی Cron از `wrangler dev --test-scheduled` و مسیر `/__scheduled?cron=...` با عبارت URL-encoded همان Cron استفاده کنید؛ پیش از آن تنظیمات ایمیل را خالی بگذارید. نبود تنظیمات ایمیل، خطای `email_not_configured` در سابقه ثبت می‌کند و ارسال موفق ثبت نمی‌شود.

## ایجاد D1 و آماده‌سازی انتشار

این دستورها سرویس ایجاد می‌کنند؛ تنها پس از تصمیم خودتان اجرا شوند. این پروژه به‌صورت خودکار چیزی ایجاد یا منتشر نمی‌کند.

1. `npx wrangler login` سپس `npx wrangler d1 create occasion-reminders`؛ شناسهٔ خروجی را در `database_id` فایل `wrangler.jsonc` جایگزین کنید.
2. `npx wrangler d1 migrations apply occasion-reminders --remote` را اجرا کنید.
3. `APP_ORIGIN` را به آدرس HTTPS نهایی Worker بدون اسلش پایانی تغییر دهید و `EMAIL_FROM` و `EMAIL_TO` را تنظیم کنید. اگر آدرس پس از ساخت Worker مشخص می‌شود، پیش از استفاده از ورود، آن را به‌روزرسانی و دوباره منتشر کنید.
4. `npx wrangler secret put GOOGLE_CLIENT_ID`، `GOOGLE_CLIENT_SECRET`، `GOOGLE_ALLOWED_SUB`، `SESSION_SECRET` و `EMAIL_API_TOKEN` را جداگانه اجرا کنید. رمز نشست باید حداقل ۳۲ نویسهٔ تصادفی باشد. secretها را commit نکنید.
5. برای ساخت `npm run build` و پس از تأیید خودتان برای انتشار `npx wrangler deploy` را اجرا کنید.

## Google OAuth

یک OAuth client از نوع Web application بسازید؛ آدرس بازگشت را دقیقاً `http://localhost:8787/auth/callback` برای توسعه و `https://YOUR-HOST/auth/callback` برای نسخهٔ منتشرشده ثبت کنید. صفحهٔ رضایت و حساب آزمایشی را در Google Cloud تنظیم کنید. `GOOGLE_ALLOWED_SUB` باید شناسهٔ پایدار عددی `sub` حساب مجاز باشد، نه ایمیل؛ آن را از پاسخ تأییدشدهٔ OpenID Connect حساب خود یا تنظیمات هویتی مورد اعتماد استخراج کنید. برنامه ثبت‌نام عمومی ندارد و تنها همان `sub` مجاز است. شناسه، رمز، state، nonce، PKCE و امضای JWT بررسی می‌شوند. اطلاعات ورود در frontend قرار نمی‌گیرد. برای تغییر حساب مجاز و ابطال همهٔ نشست‌ها، مقدار subject یا رمز نشست را عوض کنید.

## ایمیل و حریم خصوصی

در Resend دامنهٔ ارسال را اضافه کنید و رکوردهای DNS خواسته‌شده برای تأیید دامنه و DKIM را تنظیم کنید؛ `EMAIL_FROM` باید از همان دامنه باشد. نشانی `EMAIL_TO` را با حساب خود مطابقت دهید؛ در حالت آزمایشی یا دامنهٔ تأییدنشده محدودیت گیرندهٔ سرویس را بررسی کنید. توکن Resend را فقط به‌صورت secret تنظیم کنید. برای آزمون بدون ارسال واقعی از `npm test` استفاده کنید. برای آزمون واقعی بعد از انتشار، با رضایت خود یک مناسبت آزمایشی و گیرندهٔ خودتان تنظیم کنید؛ این مخزن هیچ ایمیلی خودکار به سرویس واقعی نمی‌فرستد.

وضعیت `sent` یعنی API ارائه‌دهنده درخواست را پذیرفته است، نه تضمین رسیدن به صندوق ورودی. کلید idempotency سرویس Resend تنها ۲۴ ساعت نگهداری می‌شود؛ سامانه پس از ۲۳ ساعت از اولین تلاش، ارسال مجدد را متوقف و مورد را `uncertain` می‌کند. حتی در این بازه، ارسال دقیقاً یک‌بار تضمین نمی‌شود. متن نخستین تلاش برای حفظ payload در retry ذخیره می‌شود و فقط تاریخ دقیق مناسبت را بیان می‌کند تا در ارسال دیرهنگام گمراه‌کننده نباشد. عنوان و یادداشت مناسبت در متن ایمیل به ارائه‌دهنده منتقل می‌شود؛ مقادیر شخصی و محتوای ایمیل در لاگ برنامه چاپ نمی‌شوند.

## تقویم و یادآوری

تاریخ‌ها در D1 با فرمت میلادی `YYYY-MM-DD` بدون ساعت نگهداری می‌شوند؛ تبدیل شمسی در کد مستقل از منطقهٔ مرورگر انجام می‌شود. محدودهٔ ورودی ۱۲۰۰ تا ۱۶۰۰ شمسی است. ۳۰ اسفند سال کبیسه در سال غیرکبیسه در ۲۹ اسفند تکرار می‌شود. ۷ و ۲ روز قبل محاسبه می‌شود. زمان تهران مبنای تشخیص روز است. Cron با `35 20 * * *` به وقت UTC، مطابق ۰۰:۰۵ تهران روز بعد در مقررات فعلی است؛ تغییر احتمالی قوانین ساعت ایران نیازمند بازبینی است.

Cron دوم با `*/5 * * * *` صف را هر پنج دقیقه و حداکثر ده پیام در هر اجرا پردازش می‌کند؛ بنابراین backoff یک‌دقیقه‌ای زودتر از اجرای بعدی Cron عملی نخواهد شد. خطای موقت تا شش تلاش با backoff نمایی retry می‌شود؛ خطای دائمی به `failed` و نقص پیکربندی به `blocked` می‌رود. ردیف‌های `blocked`، `failed` و `uncertain` خودکار retry نمی‌شوند و فعلاً رابط مدیریتی برای بررسی یا بازگردانی ندارند. ابتدا تنظیمات و وضعیت واقعی ارائه‌دهنده را بررسی کنید؛ بازگردانی دستی مورد نامشخص ممکن است ایمیل تکراری ایجاد کند.

بازیابی موعدهای تا هفت روز گذشته مجاز است؛ موارد قدیمی‌تر تا یک سال پس از تاریخ ثبت مناسبت با وضعیت `expired` ثبت می‌شوند و موارد بیش از یک سال به‌صورت مجزا ایجاد نمی‌شوند. بازهٔ بررسی‌نشده در `reminder_recovery_gaps` با وضعیت `history_not_scanned` قابل پیگیری است؛ این ردیف به‌تنهایی وقوع یک ارسال ازدست‌رفته را اثبات نمی‌کند. متن پیام فقط تاریخ وقوع را بیان می‌کند. یک مناسبت تازه که پس از اجرای روزانه در همان روز ثبت شود، اولین بار روز بعد توسط scheduler بررسی می‌شود. در تغییر تاریخ یا تکرار، فقط صف‌های نامعتبر لغو یا در صورت ارسال در حال انجام `uncertain` می‌شوند؛ سوابق ارسال و تلاش هنگام ویرایش حفظ می‌شوند. حذف مناسبت همچنان سوابق آن را آبشاری حذف می‌کند. اگر ویرایش هم‌زمان با تماس واقعی با ارائه‌دهنده باشد، لغو، ایمیلی را که قبلاً در حال ارسال بوده پس نمی‌گیرد.

مهاجرت `0002_reminder_engine.sql` جدول‌های قدیمی را حفظ و سوابق را به جدول‌های v2 کپی می‌کند؛ پیام‌های `processing` قدیمی برای بررسی دستی `uncertain` می‌شوند. برای پایگاه دادهٔ موجود، قبل از مهاجرت یک پشتیبان قابل‌بازیابی بگیرید و زمان‌بند/پردازشگر نسخهٔ قدیمی را متوقف و اتمام ارسال‌های درحال‌پرواز را بررسی کنید؛ سپس مهاجرت جدید و کد جدید را هماهنگ اعمال کنید. اجرای هم‌زمان طولانی نسخهٔ قدیمی و جدید پس از کپی می‌تواند داده‌ها را ناهماهنگ یا ارسال را تکراری کند. هیچ‌کدام از این عملیات به‌طور خودکار انجام نشده است.

## پشتیبان و محدودیت‌ها

از D1 با ابزار export و در محل امن پشتیبان بگیرید و بازیابی آن را جداگانه آزمایش کنید؛ سیاست نگهداری نسخه‌ها را بر اساس نیاز انتخاب کنید. عملیات بازیابی ممکن است داده‌های فعلی را جایگزین کند. فایل `.dev.vars` در Git نادیده گرفته می‌شود.

طرح رایگان Workers محدودیت ۱۰۰٬۰۰۰ درخواست روزانه و سقف CPU و subrequest دارد؛ D1 سهمیهٔ خواندن و نوشتن دارد و با تمام‌شدن سهمیه درخواست‌ها شکست می‌خورند. Cron، ترافیک، رشد تعداد مناسبت‌ها و استفاده از Resend باید جداگانه پایش شوند. Resend طرح رایگان با سقف روزانه دارد و برای دامنه یا مصرف بیشتر ممکن است هزینه ایجاد شود. طرح رایگان SLA یا تحویل تضمینی فراهم نمی‌کند. [محدودیت Workers](https://developers.cloudflare.com/workers/platform/limits/)؛ [قیمت D1](https://developers.cloudflare.com/d1/platform/pricing/)؛ [قیمت Resend](https://resend.com/pricing).


## Final production release checklist

- `wrangler.jsonc` points to a specific D1 database. Confirm the account, environment, database ID and `APP_ORIGIN` before any remote command. The present `onboarding@resend.dev` sender is a Resend testing sender: configure `EMAIL_FROM` with your verified production domain and confirm `EMAIL_TO` and the Resend account limits. Never commit secrets.
- Configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_ALLOWED_SUB`, `SESSION_SECRET` (at least 32 random characters) and `EMAIL_API_TOKEN` as Workers secrets. Register the exact HTTPS `APP_ORIGIN/auth/callback` in Google OAuth. Verify access to the allowed Google subject and the live Resend configuration independently.
- Take and verify a recoverable backup of the existing D1 database. Inspect `npx wrangler d1 migrations list occasion-reminders --remote`; after confirming the correct database and coordinating old Workers and in-flight sends, an operator can apply pending migrations with `npx wrangler d1 migrations apply occasion-reminders --remote`. This command modifies production data. Do not reset, recreate, drop, or overwrite the database. Migration 0003 adds session storage without modifying existing event or delivery records; existing sessions must log in again.
- Run `npm test` and `npm run build`, then deploy only after configuration, migration and release checks are complete using `npx wrangler deploy`. The build uses Wrangler dry-run and does not deploy. Do not invoke the email test endpoint or scheduled handler against production unless an actual email is intended.
- Cron runs in UTC: `35 20 * * *` is 00:05 the following day in Tehran under the current UTC+03:30 rules; `*/5 * * * *` processes at most ten queued messages per run. Revisit the cron if Iran's timezone law changes. Retry and delivery can be delayed by platform limits, outages, or Resend. Monitor `blocked`, `failed`, `uncertain`, `expired` and backlog rows; these statuses do not automatically recover. A Resend acceptance is not proof of inbox delivery.
- See [Cloudflare Cron documentation](https://developers.cloudflare.com/workers/configuration/cron-triggers/) and [Resend idempotency documentation](https://resend.com/changelog/idempotency-keys). Exactly-once delivery cannot be guaranteed across network failures.
