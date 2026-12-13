using System.Diagnostics;
using System.Text.Json;
using ParentalControl.Core.Data;
using ParentalControl.Core.Models;
using ParentalControl.Core.Vps;
using ParentalControl.Service.Tunnel;
using ParentalControl.Service.Web;

namespace ParentalControl.Tests.Phase4;

/// <summary>Asks queued on the VPS become one request each, once, through the live request's rules.</summary>
internal static class QueueApplyChecks
{
    public static void Run()
    {
        Phase4Host.Ensure();
        var kakak = UserRepository.Upsert("S-1-5-21-999999999-999999999-999999999-8301", "Kakak", true);
        var today = DateOnly.FromDateTime(DateTime.Now);
        QueueItem Item(long seq, string payload, string? sid = null, string kind = "extension") =>
            new(seq, sid ?? kakak.Sid, kind, JsonDocument.Parse(payload).RootElement.Clone(), DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        Ack Apply(QueueItem item) => QueueApply.ApplyAsync(item, Phase4Host.Tracker, Phase4Host.Telegram, Phase4Host.Logger).GetAwaiter().GetResult();
        try
        {
            var item = Item(7, """{"requestType":"extension","minutes":15,"reason":"homework","username":"Someone Else"}""");
            Debug.Assert(Apply(item).Result == "applied" && Apply(item).Result == "applied" && GraceRequestRepository.GetTodayRequestCount(kakak.Id, today) == 1, "Same seq twice creates one request");
            var bad = Apply(Item(8, """{"requestType":"extension","minutes":9999,"reason":"x"}"""));
            Debug.Assert(bad is { Result: "dropped", Code: ErrorCodes.RequestMinutesExtension }, "Validation refusal is dropped with the PC's code");
            Debug.Assert(Apply(Item(8, """{"requestType":"extension","minutes":10,"reason":"x"}""")) is { Result: "dropped", Code: ErrorCodes.RequestMinutesExtension }, "A repeated seq answers what it answered before");
            Debug.Assert(Apply(Item(9, """{"requestType":"extension","minutes":10,"reason":"again"}""")) is { Result: "dropped", Code: ErrorCodes.RequestPending }, "The one-pending rule still holds");
            Debug.Assert(Apply(Item(10, """{"requestType":"extension","minutes":10,"reason":"x"}""", sid: "S-1-5-21-1-2-3-4444")) is { Result: "dropped", Code: ErrorCodes.RequestNoChild }, "An unknown child is dropped");
            Debug.Assert(Apply(Item(11, """{"requestType":"extension","minutes":10,"reason":"x"}""", kind: "turn")).Result == "dropped", "An unknown kind is dropped");
            Debug.Assert(GraceRequestRepository.GetTodayRequestCount(kakak.Id, today) == 1, "Only the first ask exists");

            // A crash right after the request was created: the request carries its applied_queue row, so the retry adds nothing
            GraceRequestRepository.Create(kakak.Id, today, 5, "crashed before the ack", 99);
            Debug.Assert(Apply(Item(99, """{"requestType":"extension","minutes":5,"reason":"x"}""")).Result == "applied"
                && GraceRequestRepository.GetTodayRequestCount(kakak.Id, today) == 2, "The request and its seq are written together: a retry does not duplicate");

            // The ack survives a restart of the table reader (it is in the database)
            using var c = DatabaseManager.CreateConnection();
            using var cmd = c.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM applied_queue WHERE seq IN (7,8,9,10,11)";
            Debug.Assert((long)cmd.ExecuteScalar()! == 5, "Every seq is remembered");
        }
        finally
        {
            UserRepository.DeleteBySid(kakak.Sid);
            Phase4Host.Stop();
        }
        ScheduleChangeWithoutReason();
        Console.WriteLine("✅ Queue Apply Passed.");
    }

    /// <summary>Round 6: a schedule change needs a day and hours, not a reason. Live and queued asks accept an empty or missing one.</summary>
    private static void ScheduleChangeWithoutReason()
    {
        Phase4Host.Ensure();
        var oldMax = SettingsRepository.GetMaxDailyRequests();
        SettingsRepository.Set(SettingsRepository.KeyMaxDailyRequests, "9");
        var kid = UserRepository.Upsert("S-1-5-21-999999999-999999999-999999999-8302", "NoReasonKid", true);
        var today = DateOnly.FromDateTime(DateTime.Now);
        var target = today.AddDays(3).ToString("yyyy-MM-dd");
        try
        {
            Task<SubmitOutcome> Submit(string body, long? seq = null) =>
                RequestSubmission.SubmitAsync(body, kid.Username, false, Phase4Host.Tracker, Phase4Host.Telegram, Phase4Host.Logger, seq);

            var empty = Submit($$"""{"requestType":"schedule_change","minutes":150,"reason":"","targetDate":"{{target}}","requestedStart":"14:00","requestedEnd":"20:00"}""").GetAwaiter().GetResult();
            Debug.Assert(empty.Created, "A schedule change with an empty reason is accepted: " + empty.Code);
            var req = GraceRequestRepository.GetTodayRequest(kid.Id, today);
            Debug.Assert(req != null && req.RequestType == "schedule_change" && req.Reason == RequestSubmission.NoReason
                && req.TargetDate == DateOnly.Parse(target) && req.RequestedMinutes == 150, "It is stored with its day and hours, and a printable reason");
            GraceRequestRepository.Resolve(req!.Id, "DECLINED");

            var missing = Submit($$"""{"requestType":"schedule_change","minutes":90,"targetDate":"{{target}}","requestedStart":"15:00","requestedEnd":"20:00"}""").GetAwaiter().GetResult();
            Debug.Assert(missing.Created, "A schedule change with no reason field is accepted: " + missing.Code);
            GraceRequestRepository.Resolve(GraceRequestRepository.GetTodayRequest(kid.Id, today)!.Id, "DECLINED");

            var queued = Submit($$"""{"requestType":"schedule_change","minutes":90,"reason":"   ","targetDate":"{{target}}"}""", 4242).GetAwaiter().GetResult();
            Debug.Assert(queued.Created, "A queued one with a blank reason is accepted: " + queued.Code);
            GraceRequestRepository.Resolve(GraceRequestRepository.GetTodayRequest(kid.Id, today)!.Id, "DECLINED");

            var noDate = Submit("""{"requestType":"schedule_change","minutes":90,"reason":""}""").GetAwaiter().GetResult();
            Debug.Assert(!noDate.Created && noDate.Code == ErrorCodes.RequestBadDate, "Without a day it is still refused, with the date code");

            // an extension keeps its own rule: a reason is required
            var ext = Submit("""{"requestType":"extension","minutes":15,"reason":""}""").GetAwaiter().GetResult();
            Debug.Assert(!ext.Created && ext.Code == ErrorCodes.RequestMinutesExtension, "An extension still needs a reason");
        }
        finally
        {
            SettingsRepository.Set(SettingsRepository.KeyMaxDailyRequests, oldMax.ToString());
            UserRepository.DeleteBySid(kid.Sid);
        }
    }
}
