using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using ParentalControl.Core.Data;
using ParentalControl.Service.Tunnel;

namespace ParentalControl.Service.Web;

/// <summary>
/// Admin facade for what the VPS owns (phones and passkeys). Each route is one tunnel call, behind the same admin check
/// as the rest of /api/admin, so there is one UI whether the parent is at home or away.
/// </summary>
public static class VpsEndpoints
{
    public static void MapVpsEndpoints(this WebApplication app, Func<HttpContext, bool> checkAuth) =>
        app.MapVpsEndpoints(checkAuth, () => TunnelWorker.Current);

    /// <param name="rpc">Where calls go; tests pass a fake.</param>
    public static void MapVpsEndpoints(this WebApplication app, Func<HttpContext, bool> checkAuth, Func<ITunnelRpc?> rpc)
    {
        app.MapGet("/api/admin/vps/status", (HttpContext ctx) =>
        {
            if (!checkAuth(ctx)) return Results.Unauthorized();
            ctx.Response.Headers.CacheControl = "no-store";
            return Results.Json(new
            {
                enabled = SettingsRepository.IsVpsEnabled(),
                connected = rpc()?.Connected ?? false,
                url = SettingsRepository.Get(SettingsRepository.KeyVpsUrl, "")
            });
        });

        app.MapGet("/api/admin/devices", async Task<IResult> (HttpContext ctx) => await Relay(ctx, checkAuth, rpc, "devices.list", null));
        app.MapPost("/api/admin/devices/revoke", async Task<IResult> (HttpContext ctx) =>
            await RelayWithId(ctx, checkAuth, rpc, "devices.revoke"));
        app.MapPost("/api/admin/devices/approve", async Task<IResult> (HttpContext ctx) =>
            await RelayWithId(ctx, checkAuth, rpc, "devices.approve"));
        // "Tolak" on the Beranda: the reason (optional, 200 characters at most) is shown on the phone's status screen.
        app.MapPost("/api/admin/devices/decline", async Task<IResult> (HttpContext ctx) =>
            await RelayWithId(ctx, checkAuth, rpc, "devices.decline", withReason: true));
        app.MapGet("/api/admin/passkeys", async Task<IResult> (HttpContext ctx) => await Relay(ctx, checkAuth, rpc, "passkeys.list", null));
        app.MapPost("/api/admin/passkeys/remove", async Task<IResult> (HttpContext ctx) =>
            await RelayWithId(ctx, checkAuth, rpc, "passkeys.remove"));
        app.MapPost("/api/admin/passkeys/enroll", async Task<IResult> (HttpContext ctx) => await Relay(ctx, checkAuth, rpc, "enroll.create", null));
    }

    private static async Task<IResult> RelayWithId(HttpContext ctx, Func<HttpContext, bool> checkAuth, Func<ITunnelRpc?> rpc, string op, bool withReason = false)
    {
        if (!checkAuth(ctx)) return Results.Unauthorized();
        string? id = null;
        var reason = "";
        try
        {
            using var doc = await JsonDocument.ParseAsync(ctx.Request.Body, cancellationToken: ctx.RequestAborted);
            if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("id", out var p) && p.ValueKind == JsonValueKind.String)
                id = p.GetString();
            if (withReason && doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("reason", out var r) && r.ValueKind == JsonValueKind.String)
                reason = r.GetString() ?? "";
        }
        catch (JsonException) { }
        if (string.IsNullOrWhiteSpace(id) || id.Length > 200)
            return Results.Json(new { code = "bad_args" }, statusCode: StatusCodes.Status400BadRequest);
        if (withReason)
        {
            reason = reason.Trim();
            if (reason.Length > 200) reason = reason[..200].Trim();
            return await Relay(ctx, checkAuth, rpc, op, new { id, reason });
        }
        return await Relay(ctx, checkAuth, rpc, op, new { id });
    }

    private static async Task<IResult> Relay(HttpContext ctx, Func<HttpContext, bool> checkAuth, Func<ITunnelRpc?> rpc, string op, object? args)
    {
        if (!checkAuth(ctx)) return Results.Unauthorized();
        ctx.Response.Headers.CacheControl = "no-store";
        var link = rpc();
        if (link is not { Connected: true }) return Offline();
        try
        {
            var data = await link.CallAsync(op, args, ctx.RequestAborted);
            return Results.Json(data is { } element ? element : JsonSerializer.SerializeToElement(new { ok = true }));
        }
        catch (VpsCallException e) when (e.Code == VpsCallException.Offline) { return Offline(); }
        catch (VpsCallException e)
        {
            // The VPS's own error code (device_cap, not_found, bad_args ...); never details.
            return Results.Json(new { code = "vps." + e.Code }, statusCode: StatusCodes.Status502BadGateway);
        }
    }

    private static IResult Offline() =>
        Results.Json(new { code = "vps.offline" }, statusCode: StatusCodes.Status503ServiceUnavailable);
}
