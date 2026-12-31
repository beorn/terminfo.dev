//! Offline OSC parser control for Ghostty (#34529 Piece 55 step 2).
//!
//! Built directly from the exact `pkgs.ghostty.src` measured by Terminfo, with
//! `osc.Parser.unknown_max_bytes = 1024`. Opens no window and never becomes a run;
//! writes a single JSON record to stdout naming the source archive SHA-256, Ghostty
//! version, `unknown_max_bytes`, and what Ghostty's own VT + OSC parser returned for
//! each exact command with both ST (`ESC \`) and BEL (`0x07`) endings.
const std = @import("std");
const vt = @import("ghostty_vt");
const meta = @import("build_meta");

const CONTROL_OSC2 = "2;terminfo-osc2-control";
const CONTROL_OSC8 = "8;;https://example.com";
const CONTROL_MADE_UP_7999 = "7999;terminfo-control";

const ROW_PAYLOADS = [_][]const u8{
    "176;terminfo-test",
    "440;bell.wav",
    "555",
    "666;test-prop=value",
    "710;monospace",
    "633;A",
    "633;B",
    "633;C",
    "633;D;0",
    "633;E;ls -la;nonce123",
    "633;P;Cwd=/tmp",
};

const EndingResult = struct {
    tag: []const u8,
    truncated: bool,
    content: ?[]const u8,
};

fn parseOne(alloc: std.mem.Allocator, payload: []const u8, ending_bytes: []const u8) !EndingResult {
    var seq_buf: [512]u8 = undefined;
    const seq = try std.fmt.bufPrint(&seq_buf, "\x1b]{s}{s}", .{ payload, ending_bytes });

    var parser = vt.Parser.init();
    defer parser.deinit();
    parser.osc_parser = vt.osc.Parser.init(alloc);
    parser.osc_parser.unknown_max_bytes = meta.unknown_max_bytes;

    var dispatched: ?vt.osc.Command = null;
    for (seq) |b| {
        const actions = parser.next(b);
        for (actions) |maybe_act| {
            if (maybe_act) |act| {
                if (act == .osc_dispatch) dispatched = act.osc_dispatch;
            }
        }
    }
    if (dispatched) |cmd| {
        return switch (cmd) {
            .unknown => |u| .{
                .tag = @tagName(cmd),
                .truncated = u.truncated,
                .content = try alloc.dupe(u8, u.content),
            },
            else => .{
                .tag = @tagName(cmd),
                .truncated = false,
                .content = null,
            },
        };
    }
    return .{ .tag = "null", .truncated = false, .content = null };
}

fn writeJsonString(out: anytype, text: []const u8) !void {
    try out.writeByte('"');
    for (text) |c| {
        switch (c) {
            '"' => try out.writeAll("\\\""),
            '\\' => try out.writeAll("\\\\"),
            '\n' => try out.writeAll("\\n"),
            '\r' => try out.writeAll("\\r"),
            '\t' => try out.writeAll("\\t"),
            else => if (c < 0x20) {
                try out.print("\\u{x:0>4}", .{c});
            } else {
                try out.writeByte(c);
            },
        }
    }
    try out.writeByte('"');
}

fn writeEndingResult(out: anytype, res: EndingResult) !void {
    try out.writeAll("{\"tag\":");
    try writeJsonString(out, res.tag);
    try out.print(",\"truncated\":{}", .{res.truncated});
    if (res.content) |content| {
        try out.writeAll(",\"content\":");
        try writeJsonString(out, content);
    }
    try out.writeByte('}');
}

fn writeCommandResult(alloc: std.mem.Allocator, out: anytype, payload: []const u8) !void {
    const st = try parseOne(alloc, payload, "\x1b\\");
    defer if (st.content) |c| alloc.free(c);
    const bel = try parseOne(alloc, payload, "\x07");
    defer if (bel.content) |c| alloc.free(c);

    try out.writeAll("{\"payload\":");
    try writeJsonString(out, payload);
    try out.writeAll(",\"st\":");
    try writeEndingResult(out, st);
    try out.writeAll(",\"bel\":");
    try writeEndingResult(out, bel);
    try out.writeByte('}');
}

pub fn main(init: std.process.Init) !void {
    const alloc = init.gpa;
    var out_buf: [16384]u8 = undefined;
    var out_writer = std.Io.File.stdout().writer(init.io, &out_buf);
    const out = &out_writer.interface;

    try out.writeAll("{\"terminalId\":\"ghostty\",\"version\":");
    try writeJsonString(out, meta.ghostty_version);
    try out.writeAll(",\"sourceArchiveSha256\":");
    try writeJsonString(out, meta.source_archive_sha256);
    try out.print(",\"unknownMaxBytes\":{d},\"controls\":{{\"osc2\":", .{meta.unknown_max_bytes});
    try writeCommandResult(alloc, out, CONTROL_OSC2);
    try out.writeAll(",\"osc8\":");
    try writeCommandResult(alloc, out, CONTROL_OSC8);
    try out.writeAll(",\"madeUp7999\":");
    try writeCommandResult(alloc, out, CONTROL_MADE_UP_7999);
    try out.writeAll("},\"commands\":{");
    for (ROW_PAYLOADS, 0..) |payload, idx| {
        if (idx > 0) try out.writeByte(',');
        try writeJsonString(out, payload);
        try out.writeByte(':');
        try writeCommandResult(alloc, out, payload);
    }
    try out.writeAll("}}\n");
    try out.flush();
}
