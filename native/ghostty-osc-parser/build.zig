const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const ghostty_src = b.option([]const u8, "ghostty-src", "Path to exact pkgs.ghostty.src tree") orelse
        @panic("ghostty-osc-parser requires -Dghostty-src=<path>");
    const ghostty_version = b.option([]const u8, "ghostty-version", "Ghostty version string") orelse "1.4.0";
    const source_archive_sha256 = b.option(
        []const u8,
        "source-archive-sha256",
        "SHA-256 hex digest of the derived Ghostty source archive",
    ) orelse @panic("ghostty-osc-parser requires -Dsource-archive-sha256=<64-hex>");
    const unknown_max_bytes = b.option(usize, "unknown-max-bytes", "Parser.unknown_max_bytes setting") orelse 1024;

    const parsed_ver = std.SemanticVersion.parse(ghostty_version) catch std.SemanticVersion{
        .major = 1,
        .minor = 4,
        .patch = 0,
    };

    const terminal_opts = b.addOptions();
    const Artifact = enum { ghostty, lib };
    terminal_opts.addOption(Artifact, "artifact", .ghostty);
    terminal_opts.addOption(bool, "c_abi", false);
    terminal_opts.addOption(bool, "oniguruma", false);
    terminal_opts.addOption(bool, "simd", false);
    terminal_opts.addOption(bool, "slow_runtime_safety", false);
    terminal_opts.addOption(bool, "tmux_control_mode", false);
    terminal_opts.addOption(bool, "snapshot", true);
    terminal_opts.addOption(bool, "formatter", true);
    terminal_opts.addOption(bool, "selection", true);
    terminal_opts.addOption(bool, "search", true);
    terminal_opts.addOption(bool, "render_state", true);
    terminal_opts.addOption(bool, "input_encode", true);
    terminal_opts.addOption(bool, "color", true);
    terminal_opts.addOption(bool, "kitty_graphics", true);
    terminal_opts.addOption(bool, "grid_introspection", true);
    terminal_opts.addOption(bool, "grid_mutation", true);
    terminal_opts.addOption(bool, "pwd", true);
    terminal_opts.addOption(bool, "title", true);
    terminal_opts.addOption(bool, "semantic_prompts", true);
    terminal_opts.addOption(bool, "style", true);
    terminal_opts.addOption(bool, "mode", true);
    terminal_opts.addOption(bool, "mouse", true);
    terminal_opts.addOption(bool, "size", true);
    terminal_opts.addOption([]const u8, "version_string", ghostty_version);
    terminal_opts.addOption(usize, "version_major", parsed_ver.major);
    terminal_opts.addOption(usize, "version_minor", parsed_ver.minor);
    terminal_opts.addOption(usize, "version_patch", parsed_ver.patch);
    terminal_opts.addOption(?[]const u8, "version_pre", parsed_ver.pre);
    terminal_opts.addOption(?[]const u8, "version_build", parsed_ver.build);

    const ghostty_vt = b.createModule(.{
        .root_source_file = .{ .cwd_relative = b.fmt("{s}/src/lib_vt.zig", .{ghostty_src}) },
        .target = target,
        .optimize = optimize,
    });
    ghostty_vt.addOptions("terminal_options", terminal_opts);

    const build_meta = b.addOptions();
    build_meta.addOption([]const u8, "ghostty_version", ghostty_version);
    build_meta.addOption([]const u8, "source_archive_sha256", source_archive_sha256);
    build_meta.addOption(usize, "unknown_max_bytes", unknown_max_bytes);

    const root_mod = b.createModule(.{
        .root_source_file = b.path("main.zig"),
        .target = target,
        .optimize = optimize,
    });
    root_mod.addImport("ghostty_vt", ghostty_vt);
    root_mod.addOptions("build_meta", build_meta);

    const exe = b.addExecutable(.{
        .name = "ghostty-osc-parser",
        .root_module = root_mod,
    });
    b.installArtifact(exe);
}
