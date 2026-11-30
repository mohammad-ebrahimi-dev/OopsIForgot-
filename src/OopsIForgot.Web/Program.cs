using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.Data.Sqlite;

var builder = WebApplication.CreateBuilder(args);
var googleClientId = builder.Configuration["Authentication:Google:ClientId"];
var googleClientSecret = builder.Configuration["Authentication:Google:ClientSecret"];
var googleAllowedEmail = builder.Configuration["Authentication:Google:AllowedEmail"];
var googleEnabled = !string.IsNullOrWhiteSpace(googleClientId) && !string.IsNullOrWhiteSpace(googleClientSecret) && !string.IsNullOrWhiteSpace(googleAllowedEmail);
var authentication = builder.Services.AddAuthentication().AddCookie("GoogleTemporary", options => { options.ExpireTimeSpan = TimeSpan.FromMinutes(5); });
if (googleEnabled) authentication.AddGoogle(options =>
{
    options.ClientId = googleClientId!;
    options.ClientSecret = googleClientSecret!;
    options.SignInScheme = "GoogleTemporary";
    options.Events.OnCreatingTicket = context =>
    {
        if (!context.User.TryGetProperty("email_verified", out var verified) || verified.ValueKind != System.Text.Json.JsonValueKind.True ||
            !context.User.TryGetProperty("email", out var email) || !string.Equals(email.GetString(), googleAllowedEmail, StringComparison.OrdinalIgnoreCase))
            context.Fail("Google account is not authorized.");
        return Task.CompletedTask;
    };
    options.Events.OnRemoteFailure = context => { context.Response.Redirect("/?login=google-error"); context.HandleResponse(); return Task.CompletedTask; };
});
builder.Services.AddSingleton<EventStore>();
builder.Services.AddSingleton<ReminderSender>();
builder.Services.AddHostedService<ReminderWorker>();
builder.Services.AddRateLimiter(options => options.AddFixedWindowLimiter("login", limiter => { limiter.PermitLimit = 10; limiter.Window = TimeSpan.FromMinutes(5); limiter.QueueLimit = 0; }));
var app = builder.Build();
await app.Services.GetRequiredService<EventStore>().InitializeAsync();
app.UseDefaultFiles();
app.UseStaticFiles();
app.UseRateLimiter();
app.UseAuthentication();
var sessions = new ConcurrentDictionary<string, DateTimeOffset>();
const string cookie = "oops_session";
var appPassword = Environment.GetEnvironmentVariable("APP_PASSWORD") ?? "";
var appUsername = Environment.GetEnvironmentVariable("APP_USERNAME") ?? "admin";

app.MapPost("/api/login", (HttpContext ctx, LoginRequest req) =>
{
    var supplied = Encoding.UTF8.GetBytes(req.Password ?? "");
    var expected = Encoding.UTF8.GetBytes(appPassword);
    if (string.IsNullOrWhiteSpace(appUsername) || !string.Equals(req.Username, appUsername, StringComparison.Ordinal) || expected.Length == 0 || supplied.Length != expected.Length || !CryptographicOperations.FixedTimeEquals(supplied, expected)) return Results.Unauthorized();
    foreach (var session in sessions) if (session.Value <= DateTimeOffset.UtcNow) sessions.TryRemove(session.Key, out _);
    var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)); sessions[token] = DateTimeOffset.UtcNow.AddDays(30);
    ctx.Response.Cookies.Append(cookie, token, new CookieOptions { HttpOnly = true, Secure = ctx.Request.IsHttps, SameSite = SameSiteMode.Strict, IsEssential = true, MaxAge = TimeSpan.FromDays(30), Path = "/" });
    return Results.Ok(new { ok = true });
}).RequireRateLimiting("login");
app.MapPost("/api/logout", (HttpContext ctx) => { if (ctx.Request.Cookies.TryGetValue(cookie, out var token)) sessions.TryRemove(token, out _); ctx.Response.Cookies.Delete(cookie, new CookieOptions { Path = "/", SameSite = SameSiteMode.Strict }); return Results.Ok(); });
app.MapGet("/api/session", (HttpContext c) => SignedIn(c) ? Results.Ok(new { authenticated = true }) : Results.Unauthorized());
app.MapGet("/api/auth/google/status", () => Results.Ok(new { enabled = googleEnabled }));
app.MapGet("/api/auth/google", () => googleEnabled ? Results.Challenge(new AuthenticationProperties { RedirectUri = "/api/auth/google/complete" }, new[] { GoogleDefaults.AuthenticationScheme }) : Results.Redirect("/?login=google-unavailable"));
app.MapGet("/api/auth/google/complete", async (HttpContext ctx) =>
{
    var result = await ctx.AuthenticateAsync("GoogleTemporary");
    if (!result.Succeeded) return Results.Redirect("/?login=google-error");
    await ctx.SignOutAsync("GoogleTemporary");
    foreach (var session in sessions) if (session.Value <= DateTimeOffset.UtcNow) sessions.TryRemove(session.Key, out _);
    var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)); sessions[token] = DateTimeOffset.UtcNow.AddDays(30);
    ctx.Response.Cookies.Append(cookie, token, new CookieOptions { HttpOnly = true, Secure = ctx.Request.IsHttps, SameSite = SameSiteMode.Strict, IsEssential = true, MaxAge = TimeSpan.FromDays(30), Path = "/" });
    return Results.Redirect("/");
});
app.MapPost("/api/persian-date", (HttpContext c, PersianDateInput date) =>
{
    if (!SignedIn(c)) return Results.Unauthorized();
    try
    {
        var converted = new PersianCalendar().ToDateTime(date.Year, date.Month, date.Day, 0, 0, 0, 0);
        return Results.Ok(new { date = converted.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) });
    }
    catch (ArgumentOutOfRangeException) { return Results.BadRequest(new { error = "تاریخ شمسی معتبر نیست." }); }
});
app.MapGet("/api/events", async (HttpContext c, EventStore db) => SignedIn(c) ? Results.Ok(await db.ListAsync()) : Results.Unauthorized());
app.MapGet("/api/people", async (HttpContext c, EventStore db) => SignedIn(c) ? Results.Ok(await db.PeopleAsync()) : Results.Unauthorized());
app.MapPost("/api/people", async (HttpContext c, PersonInput x, EventStore db) =>
{
    if (!SignedIn(c)) return Results.Unauthorized();
    if (!ValidPerson(x)) return Results.BadRequest(new { error = "نام معتبر لازم است." });
    return Results.Ok(await db.SavePersonAsync(null, x));
});
app.MapPut("/api/people/{id:int}", async (HttpContext c, int id, PersonInput x, EventStore db) =>
{
    if (!SignedIn(c)) return Results.Unauthorized();
    if (!ValidPerson(x)) return Results.BadRequest(new { error = "نام معتبر لازم است." });
    return await db.SavePersonAsync(id, x) is not null ? Results.Ok(new { ok = true }) : Results.NotFound();
});
app.MapDelete("/api/people/{id:int}", async (HttpContext c, int id, EventStore db) =>
    !SignedIn(c) ? Results.Unauthorized() : await db.DeletePersonAsync(id) ? Results.NoContent() : Results.NotFound());
app.MapPost("/api/events", async (HttpContext c, EventInput x, EventStore db) =>
{
    if (!SignedIn(c)) return Results.Unauthorized();
    if (!Valid(x) || x.PersonId is not null && !await db.PersonExistsAsync(x.PersonId.Value)) return Results.BadRequest(new { error = "اطلاعات مناسبت یا یادآوری معتبر نیست." });
    return Results.Ok(await db.AddAsync(x));
});
app.MapPut("/api/events/{id:int}", async (HttpContext c, int id, EventInput x, EventStore db) =>
{
    if (!SignedIn(c)) return Results.Unauthorized();
    if (!Valid(x) || x.PersonId is not null && !await db.PersonExistsAsync(x.PersonId.Value)) return Results.BadRequest(new { error = "اطلاعات مناسبت یا یادآوری معتبر نیست." });
    return await db.UpdateAsync(id, x) ? Results.Ok(new { ok = true }) : Results.NotFound();
});
app.MapDelete("/api/events/{id:int}", async (HttpContext c, int id, EventStore db) =>
    !SignedIn(c) ? Results.Unauthorized() : await db.DeleteAsync(id) ? Results.NoContent() : Results.NotFound());
app.MapGet("/api/status", (HttpContext c) => SignedIn(c) ? Results.Ok(new { emailConfigured = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SMTP_HOST")) && !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SMTP_FROM") ?? Environment.GetEnvironmentVariable("SMTP_USER")) && !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("REMINDER_EMAIL")), smsConfigured = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SMS_API_URL")) && !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("REMINDER_PHONE")), timeZone = "Asia/Tehran" }) : Results.Unauthorized());
app.Run();

bool SignedIn(HttpContext c) => c.Request.Cookies.TryGetValue(cookie, out var token) && sessions.TryGetValue(token, out var expiry) && expiry > DateTimeOffset.UtcNow;
static bool Valid(EventInput x) => !string.IsNullOrWhiteSpace(x.Title) && x.Title.Trim().Length <= 120 && (x.Notes?.Length ?? 0) <= 500 && DateOnly.TryParseExact(x.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) && d.Year >= 622 && x.ReminderDays is { Length: > 0 and <= 10 } && x.ReminderDays.All(day => day is >= 0 and <= 365) && x.ReminderDays.Distinct().Count() == x.ReminderDays.Length;
static bool ValidPerson(PersonInput x) => !string.IsNullOrWhiteSpace(x.Name) && x.Name.Trim().Length <= 120;

record PersianDateInput(int Year, int Month, int Day);
record LoginRequest(string? Username, string? Password);
record PersonInput(string Name);
record PersonItem(int Id, string Name);
record EventInput(string Title, string Date, string? Notes, bool Annual, int? PersonId, int[] ReminderDays, bool EmailEnabled, bool SmsEnabled);
record EventItem(int Id, string Title, string Date, string? Notes, bool Annual, int? PersonId, int[] ReminderDays, bool EmailEnabled, bool SmsEnabled);

sealed class EventStore
{
    private readonly string _path = Environment.GetEnvironmentVariable("DB_PATH") ?? "data/oops.sqlite";
    private string ConnectionString => new SqliteConnectionStringBuilder { DataSource = _path, Mode = SqliteOpenMode.ReadWriteCreate }.ToString();
    private async Task<SqliteConnection> OpenAsync() { var c = new SqliteConnection(ConnectionString); await c.OpenAsync(); return c; }
    public async Task InitializeAsync()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(_path))!);
        await using var c = await OpenAsync(); var q = c.CreateCommand();
        q.CommandText = "CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,event_date TEXT NOT NULL,notes TEXT,annual INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS sent_reminders(event_id INTEGER NOT NULL,occurrence_year INTEGER NOT NULL,days_before INTEGER NOT NULL,channel TEXT NOT NULL,sent_at TEXT NOT NULL,PRIMARY KEY(event_id,occurrence_year,days_before,channel)); CREATE TABLE IF NOT EXISTS reminder_attempts(event_id INTEGER NOT NULL,occurrence_year INTEGER NOT NULL,days_before INTEGER NOT NULL,channel TEXT NOT NULL,attempted_at TEXT NOT NULL,succeeded INTEGER NOT NULL);";
        await q.ExecuteNonQueryAsync();
        q.CommandText = "CREATE TABLE IF NOT EXISTS people(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);"; await q.ExecuteNonQueryAsync();
        var columns = new HashSet<string>(); q.CommandText = "PRAGMA table_info(events)";
        await using (var reader = await q.ExecuteReaderAsync()) while (await reader.ReadAsync()) columns.Add(reader.GetString(1));
        foreach (var (name, definition) in new[] { ("person_id", "INTEGER"), ("reminder_days", "TEXT NOT NULL DEFAULT '7,2'"), ("email_enabled", "INTEGER NOT NULL DEFAULT 1"), ("sms_enabled", "INTEGER NOT NULL DEFAULT 1") })
            if (!columns.Contains(name)) { q.CommandText = $"ALTER TABLE events ADD COLUMN {name} {definition}"; await q.ExecuteNonQueryAsync(); }
    }
    public async Task<List<PersonItem>> PeopleAsync()
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "SELECT id,name FROM people ORDER BY name";
        await using var r = await q.ExecuteReaderAsync(); var people = new List<PersonItem>(); while (await r.ReadAsync()) people.Add(new(r.GetInt32(0), r.GetString(1))); return people;
    }
    public async Task<bool> PersonExistsAsync(int id) { await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "SELECT COUNT(*) FROM people WHERE id=$id"; q.Parameters.AddWithValue("$id", id); return Convert.ToInt32(await q.ExecuteScalarAsync()) > 0; }
    public async Task<PersonItem?> SavePersonAsync(int? id, PersonInput x)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.Parameters.AddWithValue("$name", x.Name.Trim());
        if (id is null) { q.CommandText = "INSERT INTO people(name) VALUES($name); SELECT last_insert_rowid()"; return new(Convert.ToInt32(await q.ExecuteScalarAsync()), x.Name.Trim()); }
        q.CommandText = "UPDATE people SET name=$name WHERE id=$id"; q.Parameters.AddWithValue("$id", id.Value); return await q.ExecuteNonQueryAsync() == 1 ? new(id.Value, x.Name.Trim()) : null;
    }
    public async Task<bool> DeletePersonAsync(int id)
    {
        await using var c = await OpenAsync(); await using var tx = (SqliteTransaction)await c.BeginTransactionAsync(); var q = c.CreateCommand(); q.Transaction = tx; q.Parameters.AddWithValue("$id", id);
        q.CommandText = "UPDATE events SET person_id=NULL WHERE person_id=$id"; await q.ExecuteNonQueryAsync(); q.CommandText = "DELETE FROM people WHERE id=$id"; var deleted = await q.ExecuteNonQueryAsync() == 1; await tx.CommitAsync(); return deleted;
    }
    public async Task<List<EventItem>> ListAsync()
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "SELECT id,title,event_date,notes,annual,person_id,reminder_days,email_enabled,sms_enabled FROM events ORDER BY event_date";
        await using var r = await q.ExecuteReaderAsync(); var items = new List<EventItem>();
        while (await r.ReadAsync()) items.Add(new(r.GetInt32(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3), r.GetInt32(4) == 1, r.IsDBNull(5) ? null : r.GetInt32(5), r.GetString(6).Split(',').Select(int.Parse).ToArray(), r.GetInt32(7) == 1, r.GetInt32(8) == 1));
        return items;
    }
    public async Task<EventItem> AddAsync(EventInput x)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "INSERT INTO events(title,event_date,notes,annual,person_id,reminder_days,email_enabled,sms_enabled) VALUES($t,$d,$n,$a,$person,$days,$email,$sms); SELECT last_insert_rowid();";
        Bind(q, x); var id = Convert.ToInt32(await q.ExecuteScalarAsync()); return new(id, x.Title.Trim(), x.Date, x.Notes, x.Annual, x.PersonId, x.ReminderDays, x.EmailEnabled, x.SmsEnabled);
    }
    public async Task<bool> UpdateAsync(int id, EventInput x)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "UPDATE events SET title=$t,event_date=$d,notes=$n,annual=$a,person_id=$person,reminder_days=$days,email_enabled=$email,sms_enabled=$sms WHERE id=$id"; Bind(q, x); q.Parameters.AddWithValue("$id", id); return await q.ExecuteNonQueryAsync() == 1;
    }
    public async Task<bool> DeleteAsync(int id)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "DELETE FROM events WHERE id=$id"; q.Parameters.AddWithValue("$id", id); var count = await q.ExecuteNonQueryAsync();
        if (count == 1) { var d = c.CreateCommand(); d.CommandText = "DELETE FROM sent_reminders WHERE event_id=$id"; d.Parameters.AddWithValue("$id", id); await d.ExecuteNonQueryAsync(); } return count == 1;
    }
    private static void Bind(SqliteCommand q, EventInput x) { q.Parameters.AddWithValue("$t", x.Title.Trim()); q.Parameters.AddWithValue("$d", x.Date); q.Parameters.AddWithValue("$n", (object?)x.Notes ?? DBNull.Value); q.Parameters.AddWithValue("$a", x.Annual ? 1 : 0); q.Parameters.AddWithValue("$person", (object?)x.PersonId ?? DBNull.Value); q.Parameters.AddWithValue("$days", string.Join(',', x.ReminderDays)); q.Parameters.AddWithValue("$email", x.EmailEnabled ? 1 : 0); q.Parameters.AddWithValue("$sms", x.SmsEnabled ? 1 : 0); }
    public async Task<List<EventItem>> DueAsync(DateOnly target)
    {
        var result = new List<EventItem>();
        var calendar = new PersianCalendar();
        var targetDate = target.ToDateTime(TimeOnly.MinValue);
        var targetYear = calendar.GetYear(targetDate);
        foreach (var e in await ListAsync())
        {
            if (!DateOnly.TryParseExact(e.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)) continue;
            if (!e.Annual) { if (d == target) result.Add(e); continue; }
            var original = d.ToDateTime(TimeOnly.MinValue);
            var month = calendar.GetMonth(original);
            var day = Math.Min(calendar.GetDayOfMonth(original), calendar.GetDaysInMonth(targetYear, month));
            if (targetYear >= calendar.GetYear(original) && calendar.GetMonth(targetDate) == month && calendar.GetDayOfMonth(targetDate) == day) result.Add(e);
        }
        return result;
    }
    public async Task<bool> ClaimAsync(int id, int year, int days, string channel)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "INSERT OR IGNORE INTO sent_reminders VALUES($id,$year,$days,$channel,$at)";
        q.Parameters.AddWithValue("$id", id); q.Parameters.AddWithValue("$year", year); q.Parameters.AddWithValue("$days", days); q.Parameters.AddWithValue("$channel", channel); q.Parameters.AddWithValue("$at", DateTimeOffset.UtcNow.ToString("O")); return await q.ExecuteNonQueryAsync() == 1;
    }
    public async Task RecordAttemptAsync(int id, int year, int days, string channel, bool succeeded)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "INSERT INTO reminder_attempts VALUES($id,$year,$days,$channel,$at,$ok)";
        q.Parameters.AddWithValue("$id", id); q.Parameters.AddWithValue("$year", year); q.Parameters.AddWithValue("$days", days); q.Parameters.AddWithValue("$channel", channel); q.Parameters.AddWithValue("$at", DateTimeOffset.UtcNow.ToString("O")); q.Parameters.AddWithValue("$ok", succeeded ? 1 : 0); await q.ExecuteNonQueryAsync();
    }
    public async Task ReleaseClaimAsync(int id, int year, int days, string channel)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "DELETE FROM sent_reminders WHERE event_id=$id AND occurrence_year=$year AND days_before=$days AND channel=$channel";
        q.Parameters.AddWithValue("$id", id); q.Parameters.AddWithValue("$year", year); q.Parameters.AddWithValue("$days", days); q.Parameters.AddWithValue("$channel", channel); await q.ExecuteNonQueryAsync();
    }
}

sealed class ReminderSender(ILogger<ReminderSender> log)
{
    public async Task<bool> EmailAsync(string message)
    {
        var host = Environment.GetEnvironmentVariable("SMTP_HOST"); var to = Environment.GetEnvironmentVariable("REMINDER_EMAIL");
        if (string.IsNullOrWhiteSpace(host) || string.IsNullOrWhiteSpace(to)) { log.LogWarning("Email is not configured; reminder was not sent."); return false; }
        try
        {
            using var mail = new MailMessage(Environment.GetEnvironmentVariable("SMTP_FROM") ?? Environment.GetEnvironmentVariable("SMTP_USER") ?? "", to, "یادآوری مناسبت", message);
            using var smtp = new SmtpClient(host, int.TryParse(Environment.GetEnvironmentVariable("SMTP_PORT"), out var port) ? port : 587) { EnableSsl = true };
            var user = Environment.GetEnvironmentVariable("SMTP_USER"); if (!string.IsNullOrWhiteSpace(user)) smtp.Credentials = new NetworkCredential(user, Environment.GetEnvironmentVariable("SMTP_PASSWORD"));
            await smtp.SendMailAsync(mail); return true;
        }
        catch (Exception e) { log.LogError("Email provider failed: {Type}", e.GetType().Name); return false; }
    }
    public async Task<bool> SmsAsync(string message)
    {
        var url = Environment.GetEnvironmentVariable("SMS_API_URL"); var to = Environment.GetEnvironmentVariable("REMINDER_PHONE");
        if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(to)) { log.LogWarning("SMS is not configured; reminder was not sent."); return false; }
        try
        {
            using var client = new HttpClient(); var token = Environment.GetEnvironmentVariable("SMS_API_TOKEN");
            if (!string.IsNullOrWhiteSpace(token)) client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
            using var response = await client.PostAsJsonAsync(url, new { to, message }); return response.IsSuccessStatusCode;
        }
        catch (Exception e) { log.LogError("SMS provider failed: {Type}", e.GetType().Name); return false; }
    }
}

sealed class ReminderWorker(IServiceScopeFactory scopes, ReminderSender sender, ILogger<ReminderWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try { await RunAsync(); } catch (Exception e) { log.LogError("Reminder run failed: {Type}", e.GetType().Name); }
            await Task.Delay(TimeSpan.FromHours(1), stoppingToken);
        }
    }
    private async Task RunAsync()
    {
        TimeZoneInfo zone; try { zone = TimeZoneInfo.FindSystemTimeZoneById("Asia/Tehran"); } catch { zone = TimeZoneInfo.FindSystemTimeZoneById("Iran Standard Time"); }
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, zone).DateTime);
        using var scope = scopes.CreateScope(); var db = scope.ServiceProvider.GetRequiredService<EventStore>();
        var configuredDays = (await db.ListAsync()).SelectMany(e => e.ReminderDays).Distinct();
        foreach (var days in configuredDays) foreach (var item in (await db.DueAsync(today.AddDays(days))).Where(e => e.ReminderDays.Contains(days)))
        {
            var year = today.AddDays(days).Year; var message = $"یادآوری: {item.Title} تا {days} روز دیگر است.";
            foreach (var channel in new[] { "email", "sms" })
            {
                if (channel == "email" && !item.EmailEnabled || channel == "sms" && !item.SmsEnabled) continue;
                if (!await db.ClaimAsync(item.Id, year, days, channel)) continue;
                var ok = channel == "email" ? await sender.EmailAsync(message + (string.IsNullOrWhiteSpace(item.Notes) ? "" : "\n" + item.Notes)) : await sender.SmsAsync(message);
                await db.RecordAttemptAsync(item.Id, year, days, channel, ok);
                if (!ok) await db.ReleaseClaimAsync(item.Id, year, days, channel);
            }
        }
    }
}
