using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Data.Sqlite;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSingleton<EventStore>();
builder.Services.AddSingleton<ReminderSender>();
builder.Services.AddHostedService<ReminderWorker>();
var app = builder.Build();
await app.Services.GetRequiredService<EventStore>().InitializeAsync();
app.UseDefaultFiles();
app.UseStaticFiles();
var sessions = new ConcurrentDictionary<string, byte>();
const string cookie = "oops_session";
var appPassword = Environment.GetEnvironmentVariable("APP_PASSWORD") ?? "";

app.MapPost("/api/login", (HttpContext ctx, LoginRequest req) =>
{
    var supplied = Encoding.UTF8.GetBytes(req.Password ?? "");
    var expected = Encoding.UTF8.GetBytes(appPassword);
    if (expected.Length == 0 || supplied.Length != expected.Length || !CryptographicOperations.FixedTimeEquals(supplied, expected)) return Results.Unauthorized();
    var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)); sessions[token] = 0;
    ctx.Response.Cookies.Append(cookie, token, new CookieOptions { HttpOnly = true, Secure = ctx.Request.IsHttps, SameSite = SameSiteMode.Strict, IsEssential = true, MaxAge = TimeSpan.FromDays(30), Path = "/" });
    return Results.Ok(new { ok = true });
});
app.MapPost("/api/logout", (HttpContext ctx) => { if (ctx.Request.Cookies.TryGetValue(cookie, out var token)) sessions.TryRemove(token, out _); ctx.Response.Cookies.Delete(cookie, new CookieOptions { Path = "/", SameSite = SameSiteMode.Strict }); return Results.Ok(); });
app.MapGet("/api/session", (HttpContext c) => SignedIn(c) ? Results.Ok(new { authenticated = true }) : Results.Unauthorized());
app.MapGet("/api/events", async (HttpContext c, EventStore db) => SignedIn(c) ? Results.Ok(await db.ListAsync()) : Results.Unauthorized());
app.MapPost("/api/events", async (HttpContext c, EventInput x, EventStore db) =>
{
    if (!SignedIn(c)) return Results.Unauthorized();
    if (!Valid(x)) return Results.BadRequest(new { error = "عنوان و تاریخ معتبر لازم است." });
    return Results.Ok(await db.AddAsync(x));
});
app.MapPut("/api/events/{id:int}", async (HttpContext c, int id, EventInput x, EventStore db) =>
{
    if (!SignedIn(c)) return Results.Unauthorized();
    if (!Valid(x)) return Results.BadRequest(new { error = "عنوان و تاریخ معتبر لازم است." });
    return await db.UpdateAsync(id, x) ? Results.Ok(new { ok = true }) : Results.NotFound();
});
app.MapDelete("/api/events/{id:int}", async (HttpContext c, int id, EventStore db) =>
    !SignedIn(c) ? Results.Unauthorized() : await db.DeleteAsync(id) ? Results.NoContent() : Results.NotFound());
app.MapGet("/api/status", () => Results.Ok(new { emailConfigured = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SMTP_HOST")), smsConfigured = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SMS_API_URL")), timeZone = "Asia/Tehran" }));
app.Run();

bool SignedIn(HttpContext c) => c.Request.Cookies.TryGetValue(cookie, out var token) && sessions.ContainsKey(token);
static bool Valid(EventInput x) => !string.IsNullOrWhiteSpace(x.Title) && DateOnly.TryParseExact(x.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _);

record LoginRequest(string? Password);
record EventInput(string Title, string Date, string? Notes, bool Annual);
record EventItem(int Id, string Title, string Date, string? Notes, bool Annual);

sealed class EventStore
{
    private readonly string _path = Environment.GetEnvironmentVariable("DB_PATH") ?? "data/oops.sqlite";
    private string ConnectionString => new SqliteConnectionStringBuilder { DataSource = _path, Mode = SqliteOpenMode.ReadWriteCreate }.ToString();
    private async Task<SqliteConnection> OpenAsync() { var c = new SqliteConnection(ConnectionString); await c.OpenAsync(); return c; }
    public async Task InitializeAsync()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(_path))!);
        await using var c = await OpenAsync(); var q = c.CreateCommand();
        q.CommandText = "CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,event_date TEXT NOT NULL,notes TEXT,annual INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS sent_reminders(event_id INTEGER NOT NULL,occurrence_year INTEGER NOT NULL,days_before INTEGER NOT NULL,channel TEXT NOT NULL,sent_at TEXT NOT NULL,PRIMARY KEY(event_id,occurrence_year,days_before,channel));";
        await q.ExecuteNonQueryAsync();
    }
    public async Task<List<EventItem>> ListAsync()
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "SELECT id,title,event_date,notes,annual FROM events ORDER BY event_date";
        await using var r = await q.ExecuteReaderAsync(); var items = new List<EventItem>();
        while (await r.ReadAsync()) items.Add(new(r.GetInt32(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3), r.GetInt32(4) == 1));
        return items;
    }
    public async Task<EventItem> AddAsync(EventInput x)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "INSERT INTO events(title,event_date,notes,annual) VALUES($t,$d,$n,$a); SELECT last_insert_rowid();";
        Bind(q, x); var id = Convert.ToInt32(await q.ExecuteScalarAsync()); return new(id, x.Title.Trim(), x.Date, x.Notes, x.Annual);
    }
    public async Task<bool> UpdateAsync(int id, EventInput x)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "UPDATE events SET title=$t,event_date=$d,notes=$n,annual=$a WHERE id=$id"; Bind(q, x); q.Parameters.AddWithValue("$id", id); return await q.ExecuteNonQueryAsync() == 1;
    }
    public async Task<bool> DeleteAsync(int id)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "DELETE FROM events WHERE id=$id"; q.Parameters.AddWithValue("$id", id); var count = await q.ExecuteNonQueryAsync();
        if (count == 1) { var d = c.CreateCommand(); d.CommandText = "DELETE FROM sent_reminders WHERE event_id=$id"; d.Parameters.AddWithValue("$id", id); await d.ExecuteNonQueryAsync(); } return count == 1;
    }
    private static void Bind(SqliteCommand q, EventInput x) { q.Parameters.AddWithValue("$t", x.Title.Trim()); q.Parameters.AddWithValue("$d", x.Date); q.Parameters.AddWithValue("$n", (object?)x.Notes ?? DBNull.Value); q.Parameters.AddWithValue("$a", x.Annual ? 1 : 0); }
    public async Task<List<EventItem>> DueAsync(DateOnly target)
    {
        var result = new List<EventItem>();
        foreach (var e in await ListAsync()) if (DateOnly.TryParse(e.Date, out var d) && (e.Annual ? d.Month == target.Month && (d.Day == target.Day || d.Month == 2 && d.Day == 29 && target.Day == 28) : d == target)) result.Add(e);
        return result;
    }
    public async Task<bool> ClaimAsync(int id, int year, int days, string channel)
    {
        await using var c = await OpenAsync(); var q = c.CreateCommand(); q.CommandText = "INSERT OR IGNORE INTO sent_reminders VALUES($id,$year,$days,$channel,$at)";
        q.Parameters.AddWithValue("$id", id); q.Parameters.AddWithValue("$year", year); q.Parameters.AddWithValue("$days", days); q.Parameters.AddWithValue("$channel", channel); q.Parameters.AddWithValue("$at", DateTimeOffset.UtcNow.ToString("O")); return await q.ExecuteNonQueryAsync() == 1;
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
        foreach (var days in new[] { 7, 2 }) foreach (var item in await db.DueAsync(today.AddDays(days)))
        {
            var year = today.AddDays(days).Year; var message = $"یادآوری: {item.Title} تا {days} روز دیگر است.";
            foreach (var channel in new[] { "email", "sms" })
            {
                if (!await db.ClaimAsync(item.Id, year, days, channel)) continue;
                var ok = channel == "email" ? await sender.EmailAsync(message + (string.IsNullOrWhiteSpace(item.Notes) ? "" : "\n" + item.Notes)) : await sender.SmsAsync(message);
                if (!ok) await db.ReleaseClaimAsync(item.Id, year, days, channel);
            }
        }
    }
}
