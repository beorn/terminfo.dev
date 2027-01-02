#!/usr/bin/env bash
set -euo pipefail

# Declared probe-batch budget (seconds). Curl /probe and host `docker start --attach`
# both follow this value for every linux group (the attach adds a fixed margin, below). @dev/3 ruling 51326e54 (2026-10-11):
# 120s curl was the artefact (ghostty 140.6s, xterm 157.9s completed under 600);
# 180s attach SIGTERM'd wezterm at 177s before classify. Do not set them apart by hand.
# A full WezTerm batch was still progressing when the shared 600s limit sent SIGTERM
# on 2026-11-04 (OOMKilled=false) and when the 1200s limit sent SIGTERM at 1196.9s
# (exit 143) on 2026-11-09 (#32889). Keep both consumers on the same shared batch budget.
# #34398: the ladder, with the commit that bought each raise, so the next raise is a recorded decision
# rather than a surprise. 180 was a literal timeout on the host attach line, before the budget was
# declared once; the rest are value changes, each read from the value line at that commit:
#   180 -> 600   d413a1ae5  declare 600s probe-batch timeout for curl and attach
#   600 -> 900   73bf985cd  allow progressing full batches fifteen minutes
#   900 -> 1200  b05c68dd6  allow shared probe batches twenty minutes
#   1200 -> 1800 ba7e4a173  raise PROBE_BATCH_TIMEOUT_SECONDS from 1200 to 1800
#   1800 -> 2400 2026-11-17 raise for the same-run control frames: a completed wezterm batch captures
#     1548 frames where the 2026-11-13 batch captured 635, and its measured wall grew 1497 -> 1873-1899 s.
#     The 2026-11-17T01:06Z run was still writing frames at 1797 s, so the 1800 s wall fired on a working
#     batch, not a hang. New trigger for the next raise: a completed batch above 1900 s of captures.
PROBE_BATCH_TIMEOUT_SECONDS=2400
# The host's clock starts before the container's, so with one number for both a slow batch always died outside, with an
# empty v3-capture.json and no named error (xterm, 2026-12-23, #47994). Derived, never set on its own.
CONTAINER_ATTACH_TIMEOUT_SECONDS=$((PROBE_BATCH_TIMEOUT_SECONDS + 600))

# curl ends with 28 when --max-time runs out.
probe_batch_failure() {
  if [[ "$1" == 28 ]]; then
    echo "Probe batch ran out of time: no complete answer within $PROBE_BATCH_TIMEOUT_SECONDS s"
  else
    echo "Probe batch HTTP request failed: $1"
  fi
}

# timeout ends with 124 when its limit runs out.
container_failure() {
  local attach_status=$1 exit_code=$2
  if [[ "$attach_status" == 124 ]]; then
    echo "Container ran out of time: still running after $CONTAINER_ATTACH_TIMEOUT_SECONDS s, stopped by the host (exit $exit_code)"
  else
    echo "Container failed (exit $exit_code)"
  fi
}

# 35020: the /probe stream opens with the daemon's keepalive -- leading JSON whitespace (space, tab, LF, CR)
# written so a stock socket timer never sees a silent socket (34753). Those bytes are transport, not payload:
# the client strips exactly that leading run once at its retention boundary
# (packages/terminfo.dev/src/daemon-client.ts stripProbeKeepalivePrefix), so the container has to strip the same
# run before it validates and hashes the body. Otherwise container-receipt.json names a sha of bytes the
# collector never retained, and placement refuses the run with "does not bind original capture bytes".
# Never a BOM, interior whitespace, trailing bytes or anything after the first non-whitespace byte.
# Bash and coreutils only: the image declares no awk (flake.nix runtimeTools), and the 2026-11-19T05:51Z ghostty
# run died here on `awk: command not found`.
strip_capture_keepalive_prefix() {
  local file=$1 offset='' count=0 byte
  local -a bytes
  read -r -d '' -a bytes < <(head -c 65536 "$file" | od -An -v -tu1) || true
  for byte in "${bytes[@]}"; do
    case $byte in
      32 | 9 | 10 | 13) count=$((count + 1)) ;;
      *)
        offset=$count
        break
        ;;
    esac
  done
  if [[ -z "$offset" ]]; then
    echo "Capture at $file is empty, or opens with nothing but keepalive whitespace in its first 65536 bytes; refusing to strip it blind" >&2
    return 1
  fi
  [[ "$offset" == 0 ]] && return 0
  tail -c "+$((offset + 1))" "$file" > "$file.keepalive-stripped"
  mv "$file.keepalive-stripped" "$file"
}

# Calibrate the source face independently of the terminal. A missing proof is a named tool gap,
# never an engine grade. The private fontconfig pins the regular face and its style companions,
# so attribute fixtures can render bold/italic without opening unrelated font fallback.
prepare_font_control() {
  local output=$1 family=$2
  shift 2
  local font='' font_sha='' matched='' pin='' config='' version='' reason='' status=probe-todo proof_state=absent
  local usual_mono='' sample='!= -> => <= ==' args style styled_font
  mkdir -p "$output/font-source"
  : > "$output/font-on.json"
  : > "$output/font-off.json"
  : > "$output/font-control.stderr"
  : > "$output/fontconfig.xml"
  args=$(jq -cn --args '$ARGS.positional' -- "$@")
  if ! font=$(fc-match -f '%{file}\n' "$family:style=Regular" 2>> "$output/font-control.stderr"); then
    proof_state='failed to load'
    reason="Font control #32062: fc-match failed for $family"
  elif [[ ! -r "$font" ]]; then
    reason="Font control #32062: selected font file is missing: $font"
  else
    font=$(readlink -f "$font")
    font_sha=$(sha256sum "$font" | cut -d ' ' -f 1)
    pin="$output/font-source/face.ttf"
    ln -s "$font" "$pin"
    # Keep the calibrated regular face, but do not flatten every styled cell to it (#31742).
    # Resolve companions before exporting the private config, while the declared family is visible.
    for style in Bold Italic 'Bold Italic'; do
      styled_font=$(fc-match -f '%{file}\n' "$family:style=$style" 2>> "$output/font-control.stderr")
      ln -s "$(readlink -f "$styled_font")" "$output/font-source/${style// /-}.ttf"
    done
    if [[ "$family" != 'DejaVu Sans Mono' ]]; then
      usual_mono=$(fc-match -f '%{file}\n' 'DejaVu Sans Mono:style=Regular' 2>> "$output/font-control.stderr" || true)
      [[ -z "$usual_mono" || ! -r "$usual_mono" ]] || usual_mono=$(readlink -f "$usual_mono")
    fi
    config="$output/fontconfig.xml"
    printf '<fontconfig><dir>%s</dir><cachedir>%s</cachedir></fontconfig>\n' \
      "$output/font-source" "$output/font-cache" > "$config"
    export FONTCONFIG_FILE="$config"
    if ! matched=$(fc-match -f '%{file}\n' "$family:style=Regular" 2>> "$output/font-control.stderr"); then
      proof_state='failed to load'
      reason='Font control #32062: private fontconfig lookup failed'
    elif [[ "$(readlink -f "$matched")" != "$font" ]]; then
      proof_state=inconclusive
      reason='Font control #32062: private fontconfig did not resolve the exact pinned file'
    elif ! command -v hb-shape > /dev/null; then
      reason='Font control #32062: missing declared hb-shape utility'
    elif ! version=$(hb-shape --version 2>> "$output/font-control.stderr"); then
      proof_state='failed to load'
      reason='Font control #32062: HarfBuzz version lookup failed'
    elif ! hb-shape --output-format=json --no-glyph-names --features=liga=1,calt=1 \
        "$font" "$sample" > "$output/font-on.json" 2>> "$output/font-control.stderr" ||
      ! hb-shape --output-format=json --no-glyph-names --features=liga=0,calt=0 \
        "$font" "$sample" > "$output/font-off.json" 2>> "$output/font-control.stderr"; then
      proof_state='failed to load'
      reason='Font control #32062: HarfBuzz shaping failed; retained stdout and stderr'
    elif ! jq -e -s 'length == 2
        and all(.[]; type == "array" and length > 0 and all(.[]; (.g | type) == "number"))
        and ((.[0] | map(.g)) != (.[1] | map(.g)))' \
        "$output/font-on.json" "$output/font-off.json" > /dev/null 2>> "$output/font-control.stderr"; then
      proof_state=inconclusive
      reason='Font control #32062: no proven ligature glyph-sequence difference with liga/calt on versus off'
    else
      status=source-capable
      proof_state=source-capable
    fi
  fi
  if [[ -n "$reason" ]]; then printf '%s; font remains PROBE TODO, no typed review\n' "$reason" >&2; fi
  jq -n --arg status "$status" --arg reason "$reason" --arg proofState "$proof_state" --arg family "$family" --arg sample "$sample" \
    --arg path "$font" --arg sha "$font_sha" --arg pin "$pin" --arg config "$config" --arg matched "$matched" \
    --arg usualMono "$usual_mono" \
    --argjson args "$args" --rawfile configBytes "$output/fontconfig.xml" \
    --arg version "$version" --rawfile on "$output/font-on.json" \
    --rawfile off "$output/font-off.json" --rawfile stderr "$output/font-control.stderr" '
    {control:"font control #32062",status:$status,reason:$reason,proofState:$proofState,
      requestedFamily:$family,face:$path,sample:$sample,source:{path:$path,sha256:$sha},
      usualMono:(if $usualMono == "" then null else {family:"DejaVu Sans Mono",path:$usualMono} end),
      launch:{args:$args,path:$pin,fontconfig:$config,fontconfigBytes:$configBytes,matched:$matched},
      harfbuzz:{version:$version,featuresOn:"liga=1,calt=1",featuresOff:"liga=0,calt=0",on:$on,off:$off,stderr:$stderr}}
    ' > "$output/font.txt"
}

# The same file is copied into the content-addressed runner input and serves
# as the container entry point. This is execution tooling, not a probe engine.
compose_receipt() {
  local host=$1 container=$2 output=$3 final_run=${4:-}
  [[ -r "$host" ]] || { echo "Missing host-measured receipt: $host" >&2; return 2; }
  [[ -r "$container" ]] || { echo "Missing container receipt: $container" >&2; return 2; }
  [[ ! -e "$output" ]] || { echo "Refusing to replace existing run receipt: $output" >&2; return 2; }
  local host_sha container_sha final_run_json=null
  if [[ -n "$final_run" ]]; then
    [[ -r "$final_run" ]] || { echo "Missing final run bytes: $final_run" >&2; return 2; }
    final_run_json=$(jq -e --arg sha "$(sha256sum "$final_run" | cut -d ' ' -f 1)" --arg path "$(basename "$final_run")" '
      if .schemaVersion == 4 and (.runId | type == "string") then {path:$path,runId:.runId,sha256:$sha}
      else error("completion receipt requires a schema-4 run with runId") end' "$final_run") || return 2
  fi
  host_sha=$(sha256sum "$host" | cut -d ' ' -f 1)
  container_sha=$(sha256sum "$container" | cut -d ' ' -f 1)
  jq -e -n --slurpfile host "$host" --slurpfile container "$container" \
    --arg hostSha "$host_sha" --arg containerSha "$container_sha" --argjson finalRun "$final_run_json" '
    ($host[0]) as $h | ($container[0]) as $c |
    if ($h.runId | type) != "string" or ($c.runId | type) != "string" then
      error("missing runId in host or container receipt")
    elif $h.runId != $c.runId then
      error("runId mismatch between host and container receipts")
    elif ($h.runtime.imageId | type) != "string" or ($h.runtime.imageTarSha256 | type) != "string" then
      error("host image identity is missing")
    elif ($c.executable.path | type) != "string" or ($c.executable.sha256 | type) != "string" or
         ($c.invocation.path | type) != "string" or ($c.invocation.sha256 | type) != "string" or
         ($c.sourceArtifact.sha256 | type) != "string" then
      error("container executable or archive identity is missing")
    elif ($h.runnerArtifact.frozenRunnerSha256 | type) != "string" or
         ($h.runnerArtifact.buildReceiptSha256 | type) != "string" or
         $c.collector.frozenRunnerSha256 != $h.runnerArtifact.frozenRunnerSha256 or
         $c.collector.buildReceiptSha256 != $h.runnerArtifact.buildReceiptSha256 then
      error("container collector bytes disagree with host runner receipt")
    elif ($c.probeRun.runId | type) != "string" or ($c.probeRun.sha256 | type) != "string" then
      error("container schema-4 capture identity is missing")
    elif $finalRun != null and $finalRun.runId != $c.probeRun.runId then
      error("final runId differs from original captured runId")
    elif ($h.selectedIDs // null) != ($c.selectedIDs // null) then
      error("host/container probe selection mismatch")
    elif ($c.display.glxinfo | type) != "string" or ($c.display.geometry | type) != "string" then
      error("container display receipt is missing")
    elif ($c.display | has("focusHelper") | not) then
      error("container display receipt does not name the owned focus helper window (#33305)")
    elif ($c.display.focusHelper.pid | type) != "number" or ($c.display.focusHelper.window | type) != "string" or
         ($c.display.focusHelper.window | length) == 0 or ($c.display.focusHelper.geometry | type) != "string" then
      error("container display receipt focus helper is not named by pid, window id and geometry")
    elif $c.clipboardFixture.runId != $h.runId or $c.clipboardFixture.profile != $h.clipboardProfile or
         ($c.clipboardFixture.sha256 | type) != "string" then
      error("container clipboard fixture disagrees with host run or profile")
    else
      $h + {
        executable:$c.executable,
        invocation:$c.invocation,
        sourceArtifact:(($h.sourceArtifact + $c.sourceArtifact)
          | if (.kind // null) == "derived-source-tree" then del(.sri) else . end),
        collector:$c.collector,
        probeRun:(if $finalRun == null then $c.probeRun else $finalRun end),
        display:$c.display,
        clipboardFixture:$c.clipboardFixture,
        sessionBus:$c.sessionBus,
        capture:$c.capture,
        receiptInputs:{hostSha256:$hostSha,containerSha256:$containerSha}
      }
    end
  ' > "$output.partial" || {
    echo "Receipt composition failed; partial output retained at $output.partial" >&2
    return 2
  }
  mv "$output.partial" "$output"
}

# #34529 Piece 43 Step 1 & Piece 49 Part 3: extract WezTerm direct control facts from ONE stored control-run file.
# Reads runId, subject.version, sha256(nonDefaultSetting.launchEvidence), image rows that proved BOTH red and blue
# (bothColorsVerified == true), and sgr.hidden when supported strictly from that record; zero fallback. Missing or
# mismatched fields yield {missing: ...}, so mux demotion stays in force.
extract_outer_image_control_record() {
  local control_run=$1 output=$2
  if [[ -z "$control_run" || ! -r "$control_run" ]]; then
    jq -n --arg reason "stored outer image control run is missing or unreadable" '{missing: $reason}' > "$output"
    return 0
  fi
  local summary
  if ! summary=$(jq -ce '
    def has_both_colors($run; $fid):
      (($run.results // []) | any(.featureId == $fid and .status == "supported"))
      and (
        (($run.rawReplies[$fid + ".callbackResponse"] // null) | if type == "string" then (try fromjson catch null) else null end)
        | (type == "object" and .bothColorsVerified == true)
      );
    def has_sgr_hidden($run):
      (($run.results // []) | any(.featureId == "sgr.hidden" and .status == "supported"));
    . as $run |
    if (.runId | type) != "string" or (.runId | length) == 0 then
      {missing: "control run lacks runId"}
    elif (.subject.kind // null) != "term" or (.subject.mux // null) != null or (.subject.outerTerminal // null) != null then
      {missing: "control run is not a direct terminal run"}
    elif (.subject.id // null) != "wezterm" then
      {missing: "control run terminal is not wezterm"}
    elif (.subject.version | type) != "string" or (.subject.version | length) == 0 then
      {missing: "control run lacks subject.version"}
    elif (.nonDefaultSetting.launchEvidence | type) != "string" or (.nonDefaultSetting.launchEvidence | length) == 0 then
      {missing: "control run lacks nonDefaultSetting.launchEvidence for start-settings hash"}
    else
      (
        (["extensions.iterm2-images", "extensions.sixel"] | map(select(has_both_colors($run; .))))
        + (if has_sgr_hidden($run) then ["sgr.hidden"] else [] end)
      ) as $features |
      if ($features | length) == 0 then
        {missing: "control run proved none of extensions.iterm2-images, extensions.sixel (both colors), or sgr.hidden"}
      else
        {
          terminalId: "wezterm",
          controlRunId: .runId,
          version: .subject.version,
          launchEvidence: .nonDefaultSetting.launchEvidence,
          supportedFeatures: $features
        }
      end
    end
  ' "$control_run" 2>/dev/null); then
    jq -n --arg reason "stored outer image control run is not valid JSON" '{missing: $reason}' > "$output"
    return 0
  fi
  if jq -e 'has("missing")' <<<"$summary" >/dev/null; then
    printf '%s\n' "$summary" > "$output"
    return 0
  fi
  local config_sha
  config_sha=$(jq -j '.launchEvidence' <<<"$summary" | sha256sum | cut -d ' ' -f 1)
  jq -c --arg sha "$config_sha" 'del(.launchEvidence) + {configSha256: $sha}' <<<"$summary" > "$output"
}

# #34529 Piece 43 Step 3: extract direct outer-terminal Kitty animation control facts from ONE stored control-run file.
# Reads runId, subject.id, subject.version, and supported status on extensions.kitty-graphics.animation; zero fallback.
extract_outer_kitty_animation_control_record() {
  local control_run=$1 output=$2
  if [[ -z "$control_run" || ! -r "$control_run" ]]; then
    jq -n --arg reason "stored outer kitty animation control run is missing or unreadable" '{missing: $reason}' > "$output"
    return 0
  fi
  if ! jq -ce '
    if (.runId | type) != "string" or (.runId | length) == 0 then
      {missing: "control run lacks runId"}
    elif (.subject.kind // null) != "term" or (.subject.mux // null) != null or (.subject.outerTerminal // null) != null then
      {missing: "control run is not a direct terminal run"}
    elif (.subject.id | type) != "string" or (.subject.id | length) == 0 then
      {missing: "control run lacks subject.id"}
    elif (.subject.version | type) != "string" or (.subject.version | length) == 0 then
      {missing: "control run lacks subject.version"}
    elif ((.results // []) | any(.featureId == "extensions.kitty-graphics.animation" and .status == "supported")) | not then
      {missing: "control run did not prove extensions.kitty-graphics.animation supported"}
    else
      {
        terminalId: .subject.id,
        controlRunId: .runId,
        version: .subject.version
      }
    end
  ' "$control_run" > "$output" 2>/dev/null; then
    jq -n --arg reason "stored outer kitty animation control run is not valid JSON" '{missing: $reason}' > "$output"
  fi
}

# #34529 Piece 50 step 4, Piece 87 Part C & Piece 112: extract direct Kitty control facts for editing.decrqcra
# (raw bytes in kitty-bytes.bin), modes.synchronized-output (screen_set_mode 2026 1 in daemon.log),
# or modes.color-scheme-reporting (screen_set_mode 2031 1 in daemon.log).
extract_outer_kitty_bytes_control_record() { extract_outer_kitty_control_record bytes "$1" "$2"; }
extract_outer_kitty_sync_control_record() { extract_outer_kitty_control_record sync "$1" "$2"; }
extract_outer_kitty_color_scheme_control_record() { extract_outer_kitty_control_record color-scheme "$1" "$2"; }
extract_outer_kitty_commands_control_record() { extract_outer_kitty_control_record commands "$1" "$2"; }

extract_outer_kitty_control_record() {
  local kind=$1 control_input=$2 output=$3
  local label="sync-output" control_run=""
  [[ "$kind" == "bytes" ]] && label="raw-bytes"
  [[ "$kind" == "color-scheme" ]] && label="color-scheme"
  [[ "$kind" == "commands" ]] && label="commands"
  if [[ "$kind" == "bytes" ]]; then
    if [[ -z "$control_input" || ! -r "$control_input" ]]; then
      jq -n --arg reason "stored direct Kitty raw-bytes control run is missing or unreadable" '{missing: $reason}' > "$output"
      return 0
    fi
    control_run="$control_input"
  elif [[ -z "$control_input" ]]; then
    jq -n --arg reason "stored direct Kitty $label control run path is empty" '{missing: $reason}' > "$output"
    return 0
  elif [[ -d "$control_input" ]]; then
    if [[ -r "$control_input/v3-run.draft.json" ]]; then
      control_run="$control_input/v3-run.draft.json"
    elif [[ -r "$control_input/raw/v3-run.draft.json" ]]; then
      control_run="$control_input/raw/v3-run.draft.json"
    else
      jq -n --arg reason "stored direct Kitty $label control directory lacks readable v3-run.draft.json" '{missing: $reason}' > "$output"
      return 0
    fi
  elif [[ -r "$control_input" ]]; then
    control_run="$control_input"
  else
    jq -n --arg reason "stored direct Kitty $label control run is missing or unreadable" '{missing: $reason}' > "$output"
    return 0
  fi
  local summary
  if ! summary=$(jq -ce '
    if (.runId | type) != "string" or (.runId | length) == 0 then
      {missing: "control run lacks runId"}
    elif (.subject.kind // null) != "term" or (.subject.mux // null) != null or (.subject.outerTerminal // null) != null then
      {missing: "control run is not a direct terminal run"}
    elif (.subject.id // null) != "kitty" then
      {missing: "control run terminal is not kitty"}
    elif (.subject.version | type) != "string" or (.subject.version | length) == 0 then
      {missing: "control run lacks subject.version"}
    else
      {
        terminalId: "kitty",
        controlRunId: .runId,
        version: .subject.version,
        executableSha256: (.provenance.executable.sha256 // null)
      }
    end
  ' "$control_run" 2>/dev/null); then
    jq -n --arg reason "stored direct Kitty $label control run is not valid JSON" '{missing: $reason}' > "$output"
    return 0
  fi
  if jq -e 'has("missing")' <<<"$summary" >/dev/null; then
    printf '%s\n' "$summary" > "$output"
    return 0
  fi
  local artifact_name="daemon.log"
  [[ "$kind" == "bytes" ]] && artifact_name="kitty-bytes.bin"
  local artifact_path
  artifact_path="$(dirname "$control_run")/$artifact_name"
  if [[ ! -r "$artifact_path" ]]; then
    jq -n --arg reason "direct Kitty control $artifact_name is missing or unreadable" '{missing: $reason}' > "$output"
    return 0
  fi
  local artifact_sha
  if [[ "$kind" == "bytes" ]]; then
    local bytes_len
    bytes_len=$(wc -c < "$artifact_path" | tr -d '[:space:]')
    if [[ -z "$bytes_len" || "$bytes_len" -le 0 ]]; then
      jq -n --arg reason "direct Kitty control kitty-bytes.bin is empty" '{missing: $reason}' > "$output"
      return 0
    fi
    if ! LC_ALL=C grep -a -F -q $'\x1b[1;1;1;1;1;5*y' "$artifact_path"; then
      jq -n --arg reason "direct Kitty control kitty-bytes.bin does not contain the DECRQCRA command" '{missing: $reason}' > "$output"
      return 0
    fi
    artifact_sha=$(sha256sum "$artifact_path" | cut -d ' ' -f 1)
    jq -c --argjson len "$bytes_len" --arg sha "$artifact_sha" \
      '. + {bytesFileLength: $len, bytesFileSha256: $sha, commandPresent: true}' <<<"$summary" > "$output"
  elif [[ "$kind" == "commands" ]]; then
    artifact_sha=$(sha256sum "$artifact_path" | cut -d ' ' -f 1)
    local c104=false c110=false c112=false c117=false c119=false c30001=false c30101=false ckg=false
    if grep -qE '^set_color_table_color 104([^0-9]|$)' "$artifact_path"; then c104=true; fi
    if grep -qE '^set_dynamic_color 110([^0-9]|$)' "$artifact_path"; then c110=true; fi
    if grep -qE '^set_dynamic_color 112([^0-9]|$)' "$artifact_path"; then c112=true; fi
    if grep -qE '^set_dynamic_color 117([^0-9]|$)' "$artifact_path"; then c117=true; fi
    if grep -qE '^set_dynamic_color 119([^0-9]|$)' "$artifact_path"; then c119=true; fi
    if grep -qE '^screen_push_dynamic_colors([^a-zA-Z0-9_]|$)' "$artifact_path"; then c30001=true; fi
    if grep -qE '^screen_pop_dynamic_colors([^a-zA-Z0-9_]|$)' "$artifact_path"; then c30101=true; fi
    if grep -qE '^graphics_command \{.*"action": "t"' "$artifact_path"; then ckg=true; fi
    jq -c \
      --arg sha "$artifact_sha" \
      --argjson c104 "$c104" \
      --argjson c110 "$c110" \
      --argjson c112 "$c112" \
      --argjson c117 "$c117" \
      --argjson c119 "$c119" \
      --argjson c30001 "$c30001" \
      --argjson c30101 "$c30101" \
      --argjson ckg "$ckg" \
      '. + {
        daemonLogSha256: $sha,
        commands: {
          "extensions.osc104-reset-palette": $c104,
          "extensions.osc110-reset-fg": $c110,
          "extensions.osc112-reset-cursor": $c112,
          "extensions.osc117-reset-highlight-bg": $c117,
          "extensions.osc119-reset-highlight-fg": $c119,
          "extensions.osc30001-color-stack-push": $c30001,
          "extensions.osc30101-color-stack-pop": $c30101,
          "extensions.kitty-graphics.transmit": $ckg
        }
      }' <<<"$summary" > "$output"
  else
    local mode_num="2026"
    [[ "$kind" == "color-scheme" ]] && mode_num="2031"
    if ! grep -qE "^screen_set_mode ${mode_num} 1$" "$artifact_path"; then
      jq -n --arg reason "direct Kitty control daemon.log does not contain screen_set_mode ${mode_num} 1" '{missing: $reason}' > "$output"
      return 0
    fi
    artifact_sha=$(sha256sum "$artifact_path" | cut -d ' ' -f 1)
    jq -c --arg sha "$artifact_sha" \
      '. + {daemonLogSha256: $sha, commandPresent: true}' <<<"$summary" > "$output"
  fi
}

# #34529 Piece 54: extract xterm --enable-trace control facts from ONE stored control run and its sibling
# Trace-parent.out (beside daemon.log). Never guesses or falls back: any missing/invalid run, build metadata,
# or trace file yields {missing: ...}, so delivered xterm rows stay open.
extract_xterm_trace_control_record() {
  local control_input=$1 output=$2
  local control_run=""
  if [[ -z "$control_input" ]]; then
    jq -n --arg reason "stored xterm trace control run path is empty" '{missing: $reason}' > "$output"
    return 0
  elif [[ -d "$control_input" ]]; then
    if [[ -r "$control_input/v3-run.draft.json" ]]; then
      control_run="$control_input/v3-run.draft.json"
    elif [[ -r "$control_input/raw/v3-run.draft.json" ]]; then
      control_run="$control_input/raw/v3-run.draft.json"
    else
      jq -n --arg reason "stored xterm trace control directory lacks readable v3-run.draft.json" '{missing: $reason}' > "$output"
      return 0
    fi
  elif [[ -r "$control_input" ]]; then
    control_run="$control_input"
  else
    jq -n --arg reason "stored xterm trace control run is missing or unreadable" '{missing: $reason}' > "$output"
    return 0
  fi
  local trace_file
  trace_file="$(dirname "$control_run")/Trace-parent.out"
  if [[ ! -s "$trace_file" || ! -r "$trace_file" ]]; then
    jq -n --arg reason "stored xterm trace control lacks readable non-empty Trace-parent.out beside daemon.log" '{missing: $reason}' > "$output"
    return 0
  fi
  local meta
  if ! meta=$(jq -ce '
    ((.rawReplies["collector.xtermBuild"] // null) | if type == "string" then (try fromjson catch null) else null end) as $build |
    if (.runId | type) != "string" or (.runId | length) == 0 then
      {missing: "xterm trace control run lacks runId"}
    elif (.subject.kind // null) != "term" or (.subject.mux // null) != null or (.subject.outerTerminal // null) != null then
      {missing: "xterm trace control run is not a direct terminal run"}
    elif (.subject.id // null) != "xterm" then
      {missing: "xterm trace control run terminal is not xterm"}
    elif (.subject.version | type) != "string" or (.subject.version | length) == 0 then
      {missing: "xterm trace control run lacks subject.version"}
    elif (.provenance.sourceArtifact.sha256 | type) != "string" or (.provenance.sourceArtifact.sha256 | test("^[0-9a-f]{64}$") | not) then
      {missing: "xterm trace control run lacks provenance.sourceArtifact.sha256"}
    elif (.nonDefaultSetting.setting // null) != "configureFlag" or (.nonDefaultSetting.value // null) != "--enable-trace" then
      {missing: "xterm trace control run lacks configureFlag = --enable-trace nonDefaultSetting"}
    elif ($build | type) != "object" or ($build.preset // null) != "trace" or ($build.configureFlags | type) != "array" or (($build.configureFlags | all(type == "string")) | not) then
      {missing: "xterm trace control run lacks collector.xtermBuild trace configureFlags"}
    elif (($build.configureFlags | index("--enable-trace")) == null) then
      {missing: "xterm trace control run configureFlags do not include --enable-trace"}
    elif ((.nonDefaultSetting.launchEvidence // "") | contains(($build.configureFlags | tojson))) | not then
      {missing: "xterm trace control run nonDefaultSetting.launchEvidence disagrees with collector.xtermBuild configureFlags"}
    else
      {
        terminalId: "xterm",
        controlRunId: .runId,
        version: .subject.version,
        sourceArchiveSha256: .provenance.sourceArtifact.sha256,
        configureFlags: $build.configureFlags
      }
    end
  ' "$control_run" 2>/dev/null); then
    jq -n --arg reason "stored xterm trace control run is not valid JSON" '{missing: $reason}' > "$output"
    return 0
  fi
  if jq -e 'has("missing")' <<<"$meta" >/dev/null; then
    printf '%s\n' "$meta" > "$output"
    return 0
  fi
  local trace_sha parsed_trace
  trace_sha=$(sha256sum "$trace_file" | cut -d ' ' -f 1)
  if ! parsed_trace=$(jq -Rsc '
    def merge_verdict($cur; $next):
      if $cur == null then $next
      elif $cur == $next then $cur
      else "mixed" end;
    def merge_cpr($cur; $next):
      if $cur == null then $next
      else ($cur and $next) end;
    split("\n")
    | map(rtrimstr("\r") | sub("[ \t]+$"; ""))
    | reduce .[] as $line (
        {prev: "", lastIdx: null, entries: []};
        if $line == "do_osc - unrecognized code" then
          (if .lastIdx != null and .entries[.lastIdx].verdictOpen then
            .entries[.lastIdx].verdict = "unrecognized" | .entries[.lastIdx].verdictOpen = false
           else . end)
          | .prev = $line
        elif $line == "do_osc found no data" then
          (if .lastIdx != null and .entries[.lastIdx].verdictOpen then
            .entries[.lastIdx].verdict = "found-no-data" | .entries[.lastIdx].verdictOpen = false
           else . end)
          | .prev = $line
        elif $line == "...request CPR" then
          (if .lastIdx != null then
            .entries[.lastIdx].verdictOpen = false | .entries[.lastIdx].sawCprReq = true
           else . end)
          | .prev = $line
        elif ($line | test("^writePtyData [0-9]+:\\\\033\\[[0-9]+;[0-9]+R$")) then
          (if .lastIdx != null and .entries[.lastIdx].sawCprReq then
            .entries[.lastIdx].cpr = true | .entries[.lastIdx].sawCprReq = false
           else . end)
          | .prev = $line
        elif ($line | startswith("do_osc ")) then
          ($line[7:]) as $payload |
          (if (.prev | startswith("CASE_ST:")) then "st"
           elif (.prev | startswith("CASE_BELL")) then "bel"
           else "unknown" end) as $term |
          .lastIdx = (.entries | length)
          | .entries += [{payload: $payload, terminator: $term, verdict: "known", verdictOpen: true, sawCprReq: false, cpr: false}]
          | .prev = $line
        elif ($line | length) > 0 then
          .prev = $line
        else
          .
        end
      )
    | .entries
    | reduce .[] as $e (
        {};
        ($e.payload) as $p |
        .[$p] = ((.[$p] // {payload: $p})
          | if $e.terminator == "st" then
              .st = merge_verdict(.st // null; $e.verdict)
              | .stCpr = merge_cpr(.stCpr; $e.cpr)
            elif $e.terminator == "bel" then
              .bel = merge_verdict(.bel // null; $e.verdict)
              | .belCpr = merge_cpr(.belCpr; $e.cpr)
            else . end)
      )
    | {
        controls: {
          osc2: (.["2;known-title-2"] // {payload: "2;known-title-2"}),
          madeUp7999: (.["7999;made-up"] // {payload: "7999;made-up"}),
          bareMadeUp7999: (.["7999"] // {payload: "7999"}),
          bareKnown4: (.["4"] // {payload: "4"}),
          osc555WithText: (.["555;made-up"] // {payload: "555;made-up"})
        },
        commands: .
      }
  ' "$trace_file" 2>/dev/null); then
    jq -n --arg reason "could not parse xterm Trace-parent.out" '{missing: $reason}' > "$output"
    return 0
  fi
  jq -c --arg traceSha "$trace_sha" --argjson parsed "$parsed_trace" \
    '. + {traceSha256: $traceSha, controls: $parsed.controls, commands: $parsed.commands}' <<<"$meta" > "$output"
}

# #34529 Piece 56A: the zone rows count as delivered, so a direct WezTerm run of them leaves the keyboard setting out,
# unless a row that needs the setting is asked for too. Every other WezTerm run keeps its start file: the image runs
# compare its SHA-256 with the one of the WezTerm around a multiplexer.
wezterm_setting_declaration() {
  local declaration=$1 ids=$2 mux=$3
  if [[ -n "$declaration" && -z "$mux" ]]; then
    jq -cn --argjson decl "$declaration" --argjson ids "$ids" '
      if ($ids != null)
        and ($ids | any(test("^extensions\\.(osc133-[abcdp]|semantic-prompts)$")))
        and ($ids - ($ids - ($decl.features // [])) == [])
      then empty else $decl end'
  elif [[ -n "$declaration" ]]; then
    printf '%s\n' "$declaration"
  fi
}

# #34529 Piece 56A: write WezTerm's return {} start file with only a file-triggered reader for our pane's
# semantic zones. Changes no key, no colour, no other option; counts as delivered, with this file and its
# SHA-256 recorded on the run.
write_wezterm_zones_config() {
  local target_file=$1
  cat <<'EOF' > "$target_file"
local wezterm = require "wezterm"
local dir = os.getenv("TERMINFO_WEZTERM_ZONES_DIR") or "/out/wezterm-zones"
if dir and dir ~= "" then
  local req_path = dir .. "/request.json"
  local res_path = dir .. "/response.json"
  local tmp_path = dir .. "/response.json.tmp"
  local last_nonce = nil
  local started = false

  local function handle_request()
    local f = io.open(req_path, "r")
    if not f then
      return
    end
    local raw = f:read("*a")
    f:close()
    if not raw or raw == "" then
      return
    end
    local ok_dec, req = pcall(wezterm.json_parse, raw)
    if not ok_dec or type(req) ~= "table" or type(req.nonce) ~= "string" or req.nonce == "" or req.nonce == last_nonce then
      return
    end
    local pane_id = tonumber(req.pane_id)
    if not pane_id then
      return
    end
    local ok_pane, pane = pcall(wezterm.mux.get_pane, pane_id)
    if not ok_pane or not pane then
      return
    end
    local ok_dims, dims = pcall(function() return pane:get_dimensions() end)
    local ok_zones, zones = pcall(function() return pane:get_semantic_zones() end)
    local at = {}
    if type(req.points) == "table" and ok_dims and type(dims) == "table" and type(dims.physical_top) == "number" then
      for i, pt in ipairs(req.points) do
        if type(pt) == "table" and type(pt.x) == "number" and type(pt.row) == "number" then
          local sy = dims.physical_top + pt.row
          local ok_at, z = pcall(function() return pane:get_semantic_zone_at(pt.x, sy) end)
          at[i] = {
            x = pt.x,
            row = pt.row,
            stable_y = sy,
            zone = (ok_at and z) or nil,
          }
        end
      end
    end
    local payload = {
      nonce = req.nonce,
      pane_id = pane:pane_id(),
      title = pane:get_title(),
      dimensions = ok_dims and dims or nil,
      zones = ok_zones and zones or {},
      at = at,
    }
    local ok_enc, encoded = pcall(wezterm.json_encode, payload)
    if not ok_enc then
      return
    end
    local out = io.open(tmp_path, "w")
    if not out then
      return
    end
    out:write(encoded)
    out:close()
    os.rename(tmp_path, res_path)
    last_nonce = req.nonce
  end

  local function poll()
    pcall(handle_request)
    wezterm.time.call_after(0.05, poll)
  end

  local function ensure_started()
    if started then
      return
    end
    started = true
    wezterm.time.call_after(0.05, poll)
  end

  wezterm.on("gui-attached", function()
    ensure_started()
  end)
  wezterm.on("update-status", function()
    ensure_started()
    pcall(handle_request)
  end)
end
return {}
EOF
}

# Write the host-measured facts once, before the container is created. Inputs below
# are the image/build metadata measured by the host portion of this launcher.
write_host_receipt() {
  jq -n \
    --argjson ids "$probe_ids" --arg run "$run_id" --arg image "$image_id" --arg tar "$image_tar_sha" \
    --arg arch "$image_arch" --arg nix "$nix_lock_revision" --arg source "$source_revision" \
    --arg root "$root_revision" --arg suite "$suite_hash" --arg bundle "$bundle_tar_sha" \
    --arg bundleNar "$bundle_sha" --arg lock "$root_lock_sha" \
    --arg runnerSha "$frozen_runner_sha" --arg receiptSha "$build_receipt_sha" \
    --arg sourceStatus "$source_status" --slurpfile build "$cli_receipt" \
    --arg collectedAt "$(date -u +%FT%TZ)" \
    --arg grace "${TERMINFO_SENTINEL_GRACE_MS:-250}" \
    --arg preset "$preset" --arg profile "$clipboard_profile" --arg version "$target_version" \
    --arg target "$target_id" --arg mux "$mux_kind" \
    --arg url "$source_url" --arg sri "$source_sri" \
    --arg kind "$proof_kind" --arg narSri "$proof_nar_sri" --arg revision "$proof_revision" \
    '{kind:"app",id:$target,version:$version,os:"linux"} as $app |
    {schemaVersion:1,kind:"linux-xvfb-container",collectedAt:$collectedAt,runId:$run,preset:$preset,clipboardProfile:$profile,sentinelGraceMs:($grace|tonumber),
      declaredTarget:(if $mux == "" then $app else {kind:"mux",id:$mux,os:"linux"} end),
      sourceArtifact:({url:$url,sri:$sri}
        + (if $mux == "" then {} else {target:$app} end)
        + (if $kind == "derived-source-tree"
           then {kind:$kind,narSri:$narSri,revision:$revision} else {} end)),
      runnerArtifact:{sha256:$bundle,narSha256:$bundleNar,
        frozenRunnerSha256:$runnerSha,buildReceiptSha256:$receiptSha,
        build:$build[0],rootBunLockSha256:$lock},
      runtime:{imageId:$image,imageTarSha256:$tar,arch:$arch,nixLockRevision:$nix,
        sourceRevision:$source,sourceTreeStatus:$sourceStatus,rootRevision:$root,suiteHash:$suite},
      status:"raw-unreviewed-history"} + (if $ids == null then {} else {selectedIDs:$ids} end)' > "$1"
}

# Check the unchanged host receipt against the container's declared image metadata.
validate_host_metadata() {
  jq -e --arg preset "$target_preset" --arg profile "$TERMINFO_CLIPBOARD_PROFILE" \
    --arg version "$target_version" --arg url "$target_source_url" \
    --arg target "$target_id" --arg mux "${TERMINFO_MUX_KIND:-}" \
    '.preset == $preset and .clipboardProfile == $profile and
     (if $mux == "" then .declaredTarget.version == $version
      else .declaredTarget == {kind:"mux",id:$mux,os:"linux"} and
        .sourceArtifact.target == {kind:"app",id:$target,version:$version,os:"linux"} end) and
     .sourceArtifact.url == $url' \
    "$1" >/dev/null || {
      echo "Container preset, profile, or target metadata disagrees with host receipt" >&2
      return 2
    }
}

# SIGTERM, then SIGKILL after TERMINFO_STOP_GRACE_SEC (default 2). Unbounded `wait` after kill
# is what kept a completed kitty batch inside the 180 s attach budget (#28552): one owned
# process ignored TERM (kitten __atexit__ / collector) and attach died 143 with receipts on
# disk. Never raise the attach budget to paper over a hang.
stop_owned_processes() {
  local grace=${TERMINFO_STOP_GRACE_SEC:-2}
  local pid still tenths=0 limit
  limit=$((grace * 10))
  for pid in "$@"; do
    [[ -n "${pid:-}" ]] || continue
    kill -0 "$pid" 2>/dev/null || continue
    kill "$pid" 2>/dev/null || true
  done
  while ((tenths < limit)); do
    still=0
    for pid in "$@"; do
      [[ -n "${pid:-}" ]] || continue
      if kill -0 "$pid" 2>/dev/null; then
        still=1
        break
      fi
    done
    ((still == 0)) && return 0
    sleep 0.1
    tenths=$((tenths + 1))
  done
  for pid in "$@"; do
    [[ -n "${pid:-}" ]] || continue
    kill -0 "$pid" 2>/dev/null || continue
    kill -KILL "$pid" 2>/dev/null || true
  done
  for pid in "$@"; do
    [[ -n "${pid:-}" ]] || continue
    wait "$pid" 2>/dev/null || true
  done
  return 0
}

# Host attach is `timeout "$CONTAINER_ATTACH_TIMEOUT_SECONDS" docker start --attach`. 143 is SIGTERM of that budget. A completed
# batch already wrote observed.json + container-receipt.json + v3-capture.json; refusing those is
# how #28552 discarded a 7.5 s kitty run. Other non-zero exits still fail.
completed_batch_survives_attach_timeout() {
  local exit_code=$1 raw=$2
  [[ "$exit_code" == 143 && -f "$raw/observed.json" && -f "$raw/container-receipt.json" && -f "$raw/v3-capture.json" ]]
}

# A producer receipt is read by the host before any container starts. When the CLI launcher is
# available alongside the receipt, the launcher records the suite hash the bundle reports via
# `terminfo.mjs --version` and refuses if the receipt disagrees, so the two cannot diverge.
require_cli_producer_receipt() {
  local receipt=$1 cli_bin=${2:-}
  [[ -r "$receipt" ]] || { echo "Missing CLI producer receipt: $receipt" >&2; return 2; }
  jq -e '
    .schemaVersion == 1 and (.probeHash | type == "string" and test("^[0-9a-f]{12}$")) and
    (.collectorRevision | type == "string" and test("^[0-9a-f]{40}$")) and
    (.bundleSha256 | type == "string" and test("^[0-9a-f]{64}$"))' \
    "$receipt" >/dev/null || { echo "Invalid CLI producer receipt" >&2; return 2; }
  local receipt_probe_hash
  receipt_probe_hash=$(jq -er .probeHash "$receipt")
  if [[ -z "$cli_bin" && -f "$(dirname "$receipt")/../bin/terminfo.mjs" && -f "$(dirname "$receipt")/terminfo.bundle.mjs" ]]; then
    cli_bin="$(dirname "$receipt")/../bin/terminfo.mjs"
  fi
  if [[ -n "$cli_bin" ]]; then
    local version_line bundle_probe_hash
    version_line=$(node "$cli_bin" --version) || return 2
    if [[ "$version_line" =~ \(([0-9a-f]{12})\)$ ]]; then
      bundle_probe_hash=${BASH_REMATCH[1]}
    else
      echo "CLI --version did not report a 12-hex suite hash: $version_line" >&2
      return 2
    fi
    if [[ "$bundle_probe_hash" != "$receipt_probe_hash" ]]; then
      echo "CLI bundle suite $bundle_probe_hash differs from producer receipt $receipt_probe_hash" >&2
      return 2
    fi
    printf '%s\n' "$bundle_probe_hash"
    return 0
  fi
  printf '%s\n' "$receipt_probe_hash"
  return 0
}

# The in-image source proof is ONE comparison for both proof kinds (@cto 2026-10-06, 27892): the
# archive the image carries - a flat upstream archive, or a tar DERIVED from the upstream tree - must
# hash to exactly the flat sha256 the image declared in TERMINFO_TARGET_SOURCE_SRI. A derived kind
# adds no second mechanism; it feeds this same check, so a wrong pin is refused here by name.
verify_source_archive_hash() { # $1 measured sha256 hex, $2 declared sri, $3 label for the message
  local measured=$1 declared=$2 label=${3:-source} expected
  [[ "$declared" == sha256-* ]] || {
    echo "$label has no declared flat sha256: ${declared:-<empty>}" >&2
    return 2
  }
  expected=$(printf '%s' "${declared#sha256-}" | base64 -d | od -An -tx1 -v | tr -d ' \n')
  [[ -n "$expected" && "$measured" == "$expected" ]] || {
    echo "$label archive differs from declared fixed hash" >&2
    return 2
  }
}

# The producer records process identities, never grants authority. The existing live owner
# independently checks the resulting receipt before every capture-side mutation/readback.
process_identity() {
  local pid=$1 value fields
  [[ "$pid" =~ ^[0-9]+$ && -r "/proc/$pid/stat" ]] || {
    echo "Receipt process $pid is not live" >&2; return 2;
  }
  value=$(cat "/proc/$pid/stat")
  read -ra fields <<< "${value##*) }"
  [[ "${fields[19]:-}" =~ ^[0-9]+$ && "${fields[4]:-}" =~ ^-?[0-9]+$ ]] || {
    echo "Receipt process $pid has invalid start ticks or tty" >&2; return 2;
  }
  jq -n --argjson pid "$pid" --arg ticks "${fields[19]}" --argjson tty "$((fields[4] & 4294967295))" \
    '{pid:$pid,startTicks:$ticks,ttyRdev:$tty}'
}

mux_receipt_target() {
  local preflight=$1 shell_pid=$2 terminal_pid=$3 collector_pid=$4 mux=$5 executable=$6 version=$7 config=$8 socket=$9 session=${10}
  local shell_identity terminal_identity collector_identity executable_sha config_sha boot_id
  shell_identity=$(process_identity "$shell_pid") || return 2
  terminal_identity=$(process_identity "$terminal_pid") || return 2
  collector_identity=$(process_identity "$collector_pid") || return 2
  executable=$(readlink -f "$executable")
  executable_sha=$(sha256sum "$executable" | cut -d ' ' -f 1)
  config_sha=$(sha256sum "$config" | cut -d ' ' -f 1)
  read -r boot_id < /proc/sys/kernel/random/boot_id
  jq -n --slurpfile preflight "$preflight" --argjson shell "$shell_identity" \
    --argjson terminal "$terminal_identity" --argjson collector "$collector_identity" \
    --arg mux "$mux" --arg boot "$boot_id" --arg executable "$executable" --arg executableSha "$executable_sha" \
    --arg version "$version" --arg config "$config" --arg configSha "$config_sha" --arg socket "$socket" --arg session "$session" \
    '{kind:"mux",mux:$mux,bootId:$boot,preflightCollector:($preflight[0]|{pid,startTicks}),outerShell:$shell,
      outerTerminal:($terminal|{pid,startTicks}),collector:($collector|{pid,startTicks}),
      executable:{path:$executable,sha256:$executableSha,version:$version},
      config:{path:$config,sha256:$configSha},socketPath:$socket,session:$session}'
}

await_owned_daemon() {
  local daemon_dir=$1 app_pid=$2 previous_pid=${3:-0} socket_receipt=${4:-} files candidate mux_socket mux_state=
  local registration read_status read_attempt vanished=no started=$SECONDS
  for _ in $(seq 1 150); do
    files=("$daemon_dir"/*.json)
    if [[ "${#files[@]}" == 1 && -f "${files[0]}" ]]; then
      # register() writes directly with writeFileSync(wx), not by rename. Read one JSON
      # snapshot: retirement may remove the old file, and one incomplete read may finish
      # on an immediate second read. Neither changes the existing poll or its interval.
      registration=
      for read_attempt in 1 2; do
        if registration=$(jq -c . "${files[0]}" 2>&1); then
          [[ -n "$registration" ]] && break
          read_status=5 # An empty file is the writer's not-yet-complete JSON too.
        else
          read_status=$?
        fi
        # jq's input/system-error status plus an absent file distinguishes retirement
        # from malformed JSON without interpreting its human diagnostic text.
        if [[ "$read_status" == 2 && ! -e "${files[0]}" ]]; then
          vanished=yes
          registration=
          break
        fi
        if [[ ( "$read_status" != 4 && "$read_status" != 5 ) || "$read_attempt" == 2 ]]; then
          if [[ "$read_status" == 4 || "$read_status" == 5 ]]; then
            echo "Daemon registration ${files[0]} has malformed JSON after $read_attempt read(s)" >&2
          else
            echo "Daemon registration ${files[0]} could not be read (jq exit $read_status)" >&2
          fi
          return 2
        fi
        echo "Daemon registration ${files[0]} has incomplete JSON; rereading once because its writer does not rename" >&2
      done
      if [[ -n "$registration" ]]; then
        candidate=$(jq -er --arg run "$TERMINFO_RUN_ID" \
          'if .runId == $run and (.port | type == "number") and (.token | type == "string") then .pid else error("wrong run ID or invalid fields") end' \
          <<< "$registration") || { echo "Daemon registration has wrong run ID or invalid fields" >&2; return 2; }
      fi
      if [[ -n "$registration" && "$candidate" != "$previous_pid" ]]; then
        if [[ -n "$socket_receipt" ]]; then
          [[ -r "$socket_receipt" ]] && IFS= read -r mux_socket < "$socket_receipt" && [[ -n "$mux_socket" ]] || {
            echo "Owned tmux socket receipt cannot supply a socket path: $socket_receipt" >&2; return 2;
          }
          mux_state=$(tmux -S "$mux_socket" display-message -p -t "terminfo-$TERMINFO_RUN_ID" \
            '#{window_name}|#{pane_current_command}') || {
            echo "Owned tmux metadata query failed on $mux_socket for terminfo-$TERMINFO_RUN_ID" >&2; return 2;
          }
        fi
        if [[ -z "$socket_receipt" || "$mux_state" == 'bun|bun' ]]; then
          printf '%s\n' "${files[0]}"
          return 0
        fi
      fi
    fi
    kill -0 "$app_pid" 2>/dev/null || { echo "Owned terminal exited before collector registration" >&2; return 2; }
    sleep 0.1
  done
  if [[ -n "$socket_receipt" && -n "$mux_state" ]]; then
    echo "Owned tmux on $mux_socket did not reach bun|bun in collector readiness: $mux_state" >&2
  else
    echo "Expected exactly one live owned collector registration, different from $previous_pid" >&2
  fi
  echo "Collector readiness waited $((SECONDS - started))s; old collector PID $previous_pid; registration file vanished: $vanished" >&2
  return 2
}

# A multiplexer takes some answers from the terminal around it, so those are measured inside a terminal that has the
# feature: Kitty by default, WezTerm for Sixel, xterm for the key and mouse modes Kitty lacks (#44175 row 20), and
# Ghostty for tmux overline / indexed underline color (#34529 Piece 46 step 4). Such a run selects only the tests it
# was made for (docs/capture-routes.private.md, Multiplexer boundaries).
validate_mux_outer() {
  local target=$1 mux=$2
  case "$target:$mux" in
    *:|kitty:*|wezterm:*|xterm:*|ghostty:tmux) return 0 ;;
    *) echo "Owned Linux mux outer must be Kitty, WezTerm, xterm, or Ghostty for tmux; got $target for $mux" >&2; return 2 ;;
  esac
}

# A mux profile is a documented user option of the multiplexer, measured as a context supplement (#33151, @cto
# 918fccd1 rule 2). Prints the subject.config the run records for MUX and PROFILE: the default is the empty-config
# path every default mux run records; a Screen profile names exactly what its config file says. Any other pair is
# refused by name. docs/data/context-supplements.ts holds the same values; the launcher test keeps them equal.
mux_profile_config() {
  local mux=$1 profile=$2
  case "$profile" in
    default)
      if [[ "$mux" == tmux ]]; then printf '%s\n' 'tmux: focus-events on'
      else printf '%s\n' /out/mux-empty.conf; fi
      ;;
    truecolor)
      if [[ "$mux" != screen ]]; then
        echo "mux profile $profile has no declared option on mux ${mux:-(none)}" >&2
        return 2
      fi
      printf '%s\n' 'screen: defscrollback 1000; truecolor on'
      ;;
    altscreen-truecolor)
      if [[ "$mux" != screen ]]; then
        echo "mux profile $profile has no declared option on mux ${mux:-(none)}" >&2
        return 2
      fi
      printf '%s\n' 'screen: defscrollback 1000; altscreen on; truecolor on'
      ;;
    set-titles)
      if [[ "$mux" != tmux ]]; then
        echo "mux profile $profile has no declared option on mux ${mux:-(none)}" >&2
        return 2
      fi
      printf '%s\n' 'tmux: focus-events on; set-titles on; set-titles-string "#T"'
      ;;
    clipboard-read)
      if [[ "$mux" != zellij ]]; then
        echo "mux profile $profile has no declared option on mux ${mux:-(none)}" >&2
        return 2
      fi
      printf '%s\n' 'zellij: dangerously_enable_paste_buffer_read true'
      ;;
    *) echo "Unknown mux profile $profile on mux ${mux:-(none)}" >&2; return 2 ;;
  esac
}

# The exact bytes Zellij starts with for PROFILE. clipboard-read (#34529): Zellij 0.46.1 answers a program that asks for
# the clipboard only with this option, which its own sample config lists with "Default: false".
zellij_config_content() {
  printf 'show_startup_tips false\nshow_release_notes false\n'
  if [[ "$1" == clipboard-read ]]; then printf 'dangerously_enable_paste_buffer_read true\n'; fi
}

# The exact bytes Screen starts with for PROFILE: the unchanged default line, then the profile's documented options
# (#33151 truecolor; #44175 altscreen-truecolor, both options Screen ships off). The mux receipt hashes this file, and
# the placement check (MUX_PROFILE_CONFIG_FILES in disposable-receipt.ts) accepts a profile's recorded config only
# when that hash matches these bytes; the launcher test keeps the two equal.
screen_config_content() {
  printf 'defscrollback 1000\n'
  if [[ "$1" == altscreen-truecolor ]]; then printf 'altscreen on\n'; fi
  if [[ "$1" == truecolor || "$1" == altscreen-truecolor ]]; then printf 'truecolor on\n'; fi
}

# The exact bytes the owned tmux server starts with for PROFILE (#32593, @cto 33919). Both profiles remove the
# status clock so calibration can restore identical pixels (#37175), retaining the bar and its grid geometry.
# set-titles forwards a pane title to the outer terminal.
# set-titles-string "#T" keeps that forwarded title the pane title itself, nonce included, rather than tmux's default
# "#S:#I:#W - ..." wrapper.
# The mux receipt hashes this file, and the placement check (MUX_PROFILE_CONFIG_FILES in disposable-receipt.ts)
# accepts a profile's recorded config only when that hash matches these bytes; the launcher test keeps the two equal.
tmux_config_content() {
  printf 'set -g status-right ""\nset -g focus-events on\n'
  if [[ "$1" == set-titles ]]; then printf 'set -g set-titles on\nset -g set-titles-string "#T"\n'; fi
}

# #34632: the two viewport steps xterm does not bind, declared in argv rather than a config file, and MERGED with
# its default table by `#override` (a plain `translations` resource would replace the table and change every other
# row). MEASURED under a private Xvfb over 200 rows on every version in XTERM_VIEWPORT_KEY_VERSIONS
# (packages/terminfo.dev/src/owned-terminal.ts): with this line shift+Home stops at the top (a Prior after it moves
# nothing), shift+End returns byte-exact to the bottom frame from both a page-up and the top, shift+Prior/Next still
# page (so the default table survived the merge), and Shift+Insert pastes PRIMARY byte-exact. Without it, shift+Home
# and shift+End change pixels but are not scroll-to-top/bottom. `scroll-forw` is this build's action name (the binary
# carries `scroll-back`, `scroll-forw`, `scroll-to`, never `scroll-forward`, which it rejects silently), and 9999 lines
# is a bounded jump: both actions clamp at the ends.
# One variable, so the launch and the paste guard below compare the same bytes.
xterm_viewport_override='XTerm*VT100.Translations: #override \n Shift<Key>Home: scroll-back(9999,line) \n Shift<Key>End: scroll-forw(9999,line)'

# xterm's default paste is Shift+Insert from PRIMARY (charproc.c:15024, #32164). A translations,
# selectToClipboard or insert-selection resource anywhere on its command line could rebind it, so the
# launcher refuses one. The ONE exception is xterm_viewport_override above, matched byte for byte: it merges with
# `#override` and so keeps the default Shift<Key>Insert: insert-selection binding, and an edited or differently
# sourced string does not match, so nothing can smuggle an Insert rebinding in under that name. Prints the first
# refused argument and succeeds; fails when there is none.
xterm_paste_rebinding_arg() {
  local arg
  for arg in "$@"; do
    if [[ "$arg" == "$xterm_viewport_override" ]]; then continue; fi
    if [[ "$arg" =~ [Tt]ranslations|selectToClipboard|insert-selection ]]; then
      printf '%s\n' "$arg"
      return 0
    fi
  done
  return 1
}

# #37259: a scheduled Linux collection can die seconds into the batch when the /probe stream closes early
# (curl 18). kitty's own log then ends on a broken X, which is the cleanup trap tearing down, so the retained
# run says nothing about WHICH process died. Record that before any teardown: the script's exit status, the
# batch status, which owned processes were still alive, and the cgroup's memory peak and events. Additive
# only - a failure to write is reported on stderr and never changes the run's exit status.
record_teardown_witness() {
  local witness=${TERMINFO_TEARDOWN_WITNESS:-/out/teardown-witness.json}
  local status=$1 batch_status=${2:-} daemon_pid=${3:-} xvfb_pid=${4:-} collector_pid=${5:-}
  local daemon_alive=false xvfb_alive=false collector_alive=false
  local cgroup=${TERMINFO_CGROUP_ROOT:-/sys/fs/cgroup}
  local peak=null current=null oom=null oom_kill=null batch_json=null
  if [[ -n "$daemon_pid" ]] && kill -0 "$daemon_pid" 2>/dev/null; then daemon_alive=true; fi
  if [[ -n "$xvfb_pid" ]] && kill -0 "$xvfb_pid" 2>/dev/null; then xvfb_alive=true; fi
  if [[ -n "$collector_pid" ]] && kill -0 "$collector_pid" 2>/dev/null; then collector_alive=true; fi
  if [[ -r "$cgroup/memory.peak" ]]; then peak=$(cat "$cgroup/memory.peak" 2>/dev/null || true); fi
  if [[ -r "$cgroup/memory.current" ]]; then current=$(cat "$cgroup/memory.current" 2>/dev/null || true); fi
  if [[ -r "$cgroup/memory.events" ]]; then
    oom=$(sed -n 's/^oom //p' "$cgroup/memory.events" 2>/dev/null || true)
    oom_kill=$(sed -n 's/^oom_kill //p' "$cgroup/memory.events" 2>/dev/null || true)
  fi
  [[ -n "$peak" ]] || peak=null
  [[ -n "$current" ]] || current=null
  [[ -n "$oom" ]] || oom=null
  [[ -n "$oom_kill" ]] || oom_kill=null
  [[ -z "$batch_status" ]] || batch_json=$batch_status
  if jq -n \
      --argjson exitStatus "$status" \
      --argjson batchStatus "$batch_json" \
      --argjson daemonAlive "$daemon_alive" \
      --argjson xvfbAlive "$xvfb_alive" \
      --argjson collectorAlive "$collector_alive" \
      --argjson memoryPeakBytes "$peak" \
      --argjson memoryCurrentBytes "$current" \
      --argjson oom "$oom" \
      --argjson oomKill "$oom_kill" \
      --arg recordedAt "$(date -u +%FT%TZ)" \
      '{schemaVersion:1,recordedAt:$recordedAt,exitStatus:$exitStatus,batchStatus:$batchStatus,
        processes:{daemonAlive:$daemonAlive,xvfbAlive:$xvfbAlive,collectorAlive:$collectorAlive},
        cgroup:{memoryPeakBytes:$memoryPeakBytes,memoryCurrentBytes:$memoryCurrentBytes,
          memoryEvents:{oom:$oom,oomKill:$oomKill}}}' \
      > "$witness.tmp" 2>/dev/null &&
     mv "$witness.tmp" "$witness"; then
    return 0
  fi
  echo "Teardown witness not written at $witness; the run's own evidence still stands" >&2
  return 1
}

# Only `docker load` reads the probe image's store copy; after it, docker holds the image and the ~1.15 GB tarball is
# bulk. The `nix build --out-link` that made it is a GC root living as long as the run dir, and the Nix cleanup
# collects only dead paths, so every kept run pinned its image for good (#38732, disk P0 #37605: 267 run dirs pinned
# 304 GB). Drop this run's root, keep the path in the run, and delete the store copy unless another root (a concurrent
# run of the same image, an older run dir) still holds it. Neither outcome fails the measurement: a copy that stays is
# said on stderr with nix-store's own reason, and the image rebuilds from the flake at the recorded revision.
release_image_root() { # $1 the prep dir holding the image.tar out-link
  local link="$1/image.tar" path status=0
  if ! path=$(readlink -- "$link"); then
    echo "kept the probe image root: $link is not the nix build out-link, so this run still pins its image" >&2
    return 0
  fi
  printf '%s\n' "$path" >"$1/image.store-path"
  rm -f -- "$link"
  # A running Nix GC holds the store's GC lock; a bounded wait keeps the measurement moving.
  timeout 120 nix-store --delete "$path" >"$1/image-release.log" 2>&1 || status=$?
  if ((status == 124)); then
    echo "kept $path in the Nix store, no longer pinned by this run: nix-store --delete waited 120 s for the GC lock" >&2
  elif ((status != 0)); then
    echo "kept $path in the Nix store, no longer pinned by this run: $(tail -n 1 "$1/image-release.log")" >&2
  fi
}

# #38538 (@cto d32ebff7): resolve container user identity from the daemon's declared
# security options and verified rootless socket ownership.
# - Rootful daemon: unchanged --user $run_uid:$run_gid, container_name=runner, rootless_host_uid="".
# - Rootless daemon (SecurityOptions includes name=rootless): verify the Docker Unix socket lives
#   under ${runtime_root}/${run_uid}/ and is owned by $run_uid, then select 0:0 (which rootless
#   userns maps onto host $run_uid) and pass TERMINFO_ROOTLESS_HOST_UID=$run_uid into the container
#   so --inside can prove /proc/self/uid_map before any probe runs.
resolve_container_identity() {
  local uid=${1:-$(id -u)}
  local gid=${2:-$(id -g)}
  local runtime_root=${3:-/run/user}
  [[ "$uid" =~ ^[1-9][0-9]*$ ]] || {
    echo "Refusing root run user" >&2
    return 2
  }
  local sec_opts
  sec_opts=$(docker info --format '{{.SecurityOptions}}') || {
    echo "Failed to inspect Docker daemon SecurityOptions" >&2
    return 2
  }
  local padded_sec_opts=" ${sec_opts//[\[\],]/ } "
  if [[ "$padded_sec_opts" == *" name=rootless "* ]]; then
    local endpoint=${DOCKER_HOST:-}
    if [[ -z "$endpoint" ]]; then
      endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}') || {
        echo "ROOTLESS_SOCKET_UNVERIFIED: rootless daemon reported without DOCKER_HOST or inspectable context endpoint" >&2
        return 2
      }
    fi
    if [[ "$endpoint" != unix://* ]]; then
      echo "ROOTLESS_SOCKET_UNVERIFIED: expected unix:// socket under ${runtime_root}/${uid}/, observed endpoint '$endpoint'" >&2
      return 2
    fi
    local socket_path=${endpoint#unix://}
    if [[ ! -S "$socket_path" ]]; then
      echo "ROOTLESS_SOCKET_UNVERIFIED: expected Unix socket under ${runtime_root}/${uid}/, observed non-socket '$socket_path'" >&2
      return 2
    fi
    local canonical_root canonical_socket socket_owner
    canonical_root=$(readlink -f "$runtime_root") || {
      echo "ROOTLESS_SOCKET_UNVERIFIED: cannot resolve runtime root '$runtime_root'" >&2
      return 2
    }
    canonical_socket=$(readlink -f "$socket_path") || {
      echo "ROOTLESS_SOCKET_UNVERIFIED: cannot resolve socket path '$socket_path'" >&2
      return 2
    }
    if [[ "$canonical_socket" != "${canonical_root}/${uid}/"* ]]; then
      echo "ROOTLESS_SOCKET_UNVERIFIED: expected socket under '${canonical_root}/${uid}/', observed '$canonical_socket'" >&2
      return 2
    fi
    socket_owner=$(stat -c %u "$canonical_socket") || {
      echo "ROOTLESS_SOCKET_UNVERIFIED: cannot stat socket '$canonical_socket'" >&2
      return 2
    }
    if [[ "$socket_owner" != "$uid" ]]; then
      echo "ROOTLESS_SOCKET_UNVERIFIED: expected socket '$canonical_socket' owned by uid $uid, observed uid $socket_owner" >&2
      return 2
    fi
    container_uid=0
    container_gid=0
    container_user="0:0"
    container_name=root
    rootless_host_uid=$uid
    # #38538 (@cto 08154baf): xterm calls initgroups when getpwuid(0) resolves (from the /etc/passwd
    # mount required by alacritty/ghostty), and that needs CAP_SETGID in the userns. Strictly SETGID
    # alone — never SETUID, and never added on the rootful path.
    container_cap_args=(--cap-add SETGID)
  else
    container_uid=$uid
    container_gid=$gid
    container_user="$uid:$gid"
    container_name=runner
    rootless_host_uid=""
    container_cap_args=()
  fi
}

# #38538 (@cto d32ebff7, 08154baf): container-side identity proof executed before any probe starts.
# - When TERMINFO_ROOTLESS_HOST_UID is set, the first line of /proc/self/uid_map MUST be exact
#   `0 <TERMINFO_ROOTLESS_HOST_UID> 1`, and CapEff in /proc/self/status MUST be exact `0x40`
#   (CAP_SETGID alone); prints CapEff and refuses any mismatch loudly with ROOTLESS_PROOF_FAILED.
# - When TERMINFO_ROOTLESS_HOST_UID is unset (rootful path), container uid 0 is refused.
verify_container_identity() {
  local uid_map_path=${1:-/proc/self/uid_map}
  local status_path=${2:-/proc/self/status}
  if [[ -n "${TERMINFO_ROOTLESS_HOST_UID:-}" ]]; then
    local expected_uid=$TERMINFO_ROOTLESS_HOST_UID
    if [[ ! "$expected_uid" =~ ^[1-9][0-9]*$ ]]; then
      echo "ROOTLESS_PROOF_FAILED: expected non-zero numeric TERMINFO_ROOTLESS_HOST_UID, observed '$expected_uid'" >&2
      return 2
    fi
    local expected_line="0 $expected_uid 1"
    if [[ ! -r "$uid_map_path" ]]; then
      echo "ROOTLESS_PROOF_FAILED: unreadable $uid_map_path (expected '$expected_line', observed '<unreadable>')" >&2
      return 2
    fi
    local raw_line="" map_in="" map_out="" map_len="" map_extra=""
    IFS= read -r raw_line < "$uid_map_path" || true
    read -r map_in map_out map_len map_extra <<< "$raw_line" || true
    local observed="${map_in}${map_out:+ $map_out}${map_len:+ $map_len}${map_extra:+ $map_extra}"
    [[ -n "$observed" ]] || observed="<empty>"
    if [[ "$map_in" != "0" || "$map_out" != "$expected_uid" || "$map_len" != "1" || -n "$map_extra" ]]; then
      echo "ROOTLESS_PROOF_FAILED: uid_map first line mismatch (expected '$expected_line', observed '$observed')" >&2
      return 2
    fi
    if [[ ! -r "$status_path" ]]; then
      echo "ROOTLESS_PROOF_FAILED: unreadable $status_path (expected CapEff '0x40', observed '<unreadable>')" >&2
      return 2
    fi
    local cap_eff="" status_line=""
    while IFS= read -r status_line; do
      if [[ "$status_line" == CapEff:* ]]; then
        cap_eff=${status_line#CapEff:}
        cap_eff=${cap_eff#"${cap_eff%%[![:space:]]*}"}
        cap_eff=${cap_eff%"${cap_eff##*[![:space:]]}"}
        break
      fi
    done < "$status_path"
    [[ -n "$cap_eff" ]] || cap_eff="<missing>"
    echo "CapEff=$cap_eff" >&2
    if [[ ! "$cap_eff" =~ ^[0-9a-fA-F]+$ ]] || (( 16#$cap_eff != 0x40 )); then
      echo "ROOTLESS_PROOF_FAILED: CapEff mismatch (expected '0x40' / '0000000000000040' (SETGID alone), observed '$cap_eff')" >&2
      return 2
    fi
    return 0
  fi
  [[ "$(id -u)" != 0 ]] || {
    echo "Refusing root container user" >&2
    return 2
  }
}

needs_emoji_fontconfig() {
  local target_id=$1
  local mux_kind=${2:-}
  local selected_ids=${3:-null}
  [[ -z "$mux_kind" && ( "$target_id" == kitty || "$target_id" == xterm || "$target_id" == alacritty ) ]] || return 1
  [[ "$selected_ids" == '["text.wide.emoji-flags"]' ]]
}

activate_emoji_fontconfig() {
  local output=$1
  local emoji_conf=${TERMINFO_EMOJI_FONTCONFIG:-}
  local emoji_ver=${TERMINFO_EMOJI_FONT_VERSION:-}
  [[ -n "$emoji_conf" && -r "$emoji_conf" ]] || {
    echo "Emoji fontconfig is missing or unreadable: ${emoji_conf:-unset}" >&2
    return 2
  }
  export FONTCONFIG_FILE="$emoji_conf"
  local match_line family file sha
  if ! match_line=$(fc-match -f '%{family}|%{file}\n' 'Noto Color Emoji' 2>"$output/emoji-font.stderr"); then
    echo "fc-match failed for Noto Color Emoji under $FONTCONFIG_FILE" >&2
    cat "$output/emoji-font.stderr" >&2
    return 2
  fi
  family=${match_line%%|*}
  file=${match_line#*|}
  if [[ "$family" != *'Noto Color Emoji'* || -z "$file" || ! -r "$file" ]]; then
    echo "Noto Color Emoji not found by fontconfig ($FONTCONFIG_FILE): got ${match_line:-empty}" >&2
    return 2
  fi
  file=$(readlink -f "$file")
  sha=$(sha256sum "$file" | cut -d ' ' -f 1)
  jq -cn --arg family "$family" --arg version "$emoji_ver" --arg path "$file" --arg sha "$sha" --arg fontconfig "$FONTCONFIG_FILE" \
    '{family:$family,version:$version,path:$path,sha256:$sha,fontconfig:$fontconfig}' > "$output/emoji-font.json"
  export TERMINFO_EMOJI_FONT="$(cat "$output/emoji-font.json")"
}

needs_direct_link_recorder() {
  local target_id=$1
  local mux_kind=${2:-}
  local selected_ids=${3:-null}
  [[ -z "$mux_kind" && ( "$target_id" == alacritty || "$target_id" == ghostty ) ]] || return 1
  [[ "$selected_ids" == null ]] || jq -e 'type == "array" and index("extensions.osc8") != null' <<<"$selected_ids" >/dev/null
}

setup_link_recorder() {
  local dir=$1
  export TERMINFO_LINK_RECORD="$dir/opened-links.txt"
  mkdir -p -m 700 "$dir/link-recorder"
  printf '#!%s\nprintf "%%s\\n" "$1" >> %q\n' "$(command -v bash)" "$TERMINFO_LINK_RECORD" \
    > "$dir/link-recorder/xdg-open"
  chmod 700 "$dir/link-recorder/xdg-open"
  PATH="$dir/link-recorder:$PATH" xdg-open try && [[ "$(cat "$TERMINFO_LINK_RECORD")" == try ]] || {
    echo "The link recorder does not run" >&2; return 2
  }
  : > "$TERMINFO_LINK_RECORD"
}

# The launcher uses this same function after Docker exits. Shell-level checks
# can source it with owned temporary receipts without starting an image.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then
  return 0
fi

if [[ "${1:-}" == "--mux-inner" ]]; then
  unset TERM_PROGRAM TERM_PROGRAM_VERSION
  exec bun "$TERMINFO_RUNNER" test --serve
fi

if [[ "${1:-}" == "--mux-shell" ]]; then
  if [[ "$TERMINFO_MUX_KIND" == zellij && -z "${TERMINFO_MUX_SUBREAPER:-}" ]]; then
    # Zellij daemonizes its server (#38759). Re-exec this shell as a child subreaper (same PID and start ticks) so it
    # adopts that server and the collector's ancestry still reaches the outer terminal; see linux-subreaper-exec.ts.
    export TERMINFO_MUX_SUBREAPER=1
    exec bun "$(dirname "$TERMINFO_RUNNER")/linux-subreaper-exec.ts" bash "$0" "$@"
  fi
  mux_output=$2
  printf '%s\n' "$$" > "$mux_output/outer-shell.pid"
  bun "$TERMINFO_RUNNER" test --serve <&0 2>"$mux_output/preflight-collector.stderr" &
  preflight_pid=$!
  preflight_status=0
  wait "$preflight_pid" || preflight_status=$?
  [[ "$preflight_status" == 0 || "$preflight_status" == 143 ]] || {
    echo "Outer preflight collector failed: $preflight_status" >&2; exit "$preflight_status";
  }
  mux_session="terminfo-$TERMINFO_RUN_ID"
  mux_config="$mux_output/mux-empty.conf"
  : > "$mux_config"
  chmod 600 "$mux_config"
  # Plant the test-only 22-character sentinel token in the multiplexer's launch environment (#38754, @cto 953d6a6c)
  # after the outer preflight collector has finished, so the pane's child reader can compare its OSC7577_TOKEN in memory.
  export OSC7577_TOKEN="SSSSSSSSSSSSSSSSSSSSSS"
  case "$TERMINFO_MUX_KIND" in
    tmux)
      unset TERM_PROGRAM TERM_PROGRAM_VERSION
      mux_socket="$HOME/$mux_session.sock"
      printf '%s\n' "$mux_socket" > "$mux_output/mux-socket.txt"
      tmux_config_content "${TERMINFO_MUX_PROFILE:-default}" > "$mux_config"
      tmux -D -S "$mux_socket" -f "$mux_config" </dev/null >"$mux_output/mux-server.log" 2>&1 &
      mux_server=$!
      for _ in $(seq 1 100); do
        [[ -S "$mux_socket" ]] && break
        kill -0 "$mux_server" || { echo "Owned tmux server exited" >&2; exit 2; }
        sleep 0.05
      done
      [[ -S "$mux_socket" ]] || { echo "Owned tmux socket was not created" >&2; exit 2; }
      # Start the final collector command before tmux names the window for raster calibration.
      tmux -S "$mux_socket" new-session -s "$mux_session" bun "$TERMINFO_RUNNER" test --serve
      tmux -S "$mux_socket" kill-server
      wait "$mux_server"
      ;;
    screen)
      screen_config_content "${TERMINFO_MUX_PROFILE:-default}" > "$mux_config"
      export SCREENDIR="$HOME/.screen"
      mkdir -m 700 "$SCREENDIR"
      screen -S "$mux_session" -c "$mux_config" bash "$0" --mux-inner
      ;;
    herdr)
      # herdr 0.9.5 (#38759, #38850): a headless server owns the session socket; this shell's foreground client is the
      # one attached display. HERDR_CONFIG_PATH points at the receipt's config, so no user config is read. Turn off the
      # first-run onboarding dialog, background herdr.dev checks, mobile single-column chrome (the Kitty container is
      # 61 columns wide, below herdr's default mobile_width_threshold = 64), sidebar, tab bar, borders, scrollbars (which
      # otherwise repaint column 61 across alternate-screen transitions and prevent restoreGrid from settling), and toasts.
      cat <<'EOF' > "$mux_config"
onboarding = false
[update]
version_check = false
manifest_check = false
[ui]
mobile_width_threshold = 0
sidebar_start_collapsed = true
sidebar_collapsed_mode = "hidden"
hide_tab_bar_when_single_tab = true
pane_borders = "off"
pane_outer_borders = false
pane_scrollbars = false
[ui.toast]
delivery = "off"
[ui.toast.clipboard]
enabled = false
[ui.sound]
enabled = false
EOF
      # #34529: the outer log needs one command that Herdr writes out beside the pane's text. As delivered it writes no
      # pane title and no link (its manual: links go out only without mouse capture). This setting adds the pane's title
      # to Herdr's own. It is a means of seeing in the log and decides nothing, so it is set under Kitty only.
      if [[ "${TERMINFO_TARGET_ID:-}" == kitty ]]; then
        sed -i '/^\[ui\]$/a window_title = "{hostname}: {workspace} | {terminal_title}"' "$mux_config"
        # Herdr's client opens a Ctrl-clicked link with xdg-open. This recorder writes the address down and opens
        # nothing; only the client below finds it on its PATH. It stands beside the record: Docker lets nothing run
        # from the private HOME (noexec), so it is tried once here.
        setup_link_recorder "$mux_output" || exit 2
      fi
      unset TERM_PROGRAM TERM_PROGRAM_VERSION
      export XDG_CONFIG_HOME="$HOME/.config" HERDR_CONFIG_PATH="$mux_config"
      # herdr.sock is the API socket the CLI verbs use; an attached client connects to herdr-client.sock, so that is
      # the socket the receipt names and the attachment proof pairs with the client (measured on herdr 0.9.5).
      mux_api_socket="$XDG_CONFIG_HOME/herdr/sessions/$mux_session/herdr.sock"
      mux_socket="$XDG_CONFIG_HOME/herdr/sessions/$mux_session/herdr-client.sock"
      mux_internal_log="$XDG_CONFIG_HOME/herdr/sessions/$mux_session/herdr-server.log"
      printf '%s\n' "$mux_socket" > "$mux_output/mux-socket.txt"
      setsid herdr --session "$mux_session" server </dev/null >"$mux_output/mux-server.log" 2>&1 &
      mux_server=$!
      for _ in $(seq 1 100); do
        [[ -S "$mux_api_socket" && -S "$mux_socket" ]] && break
        kill -0 "$mux_server" || { echo "Owned herdr server exited" >&2; exit 2; }
        sleep 0.05
      done
      [[ -S "$mux_api_socket" && -S "$mux_socket" ]] || { echo "Owned herdr sockets were not created" >&2; exit 2; }
      herdr --session "$mux_session" workspace create --cwd "$mux_output" --label "$mux_session" --focus \
        >"$mux_output/mux-workspace.json" 2>>"$mux_output/mux-server.log" || {
        echo "Owned herdr workspace was not created" >&2; exit 2;
      }
      mux_pane=$(jq -er 'first(.. | .pane_id? // empty)' "$mux_output/mux-workspace.json") || {
        echo "Owned herdr workspace reply names no pane: $mux_output/mux-workspace.json" >&2; exit 2;
      }
      printf -v herdr_collector 'exec bun %q test --serve' "$TERMINFO_RUNNER"
      mux_shell=$$
      (
        # Start the collector only once THIS shell's client is attached and its surface is active at the outer
        # terminal's dimensions; exec makes the server its direct parent, which the attachment proof reads
        # (collector -> server -> outer shell). herdr keeps a client attached after its last pane exits, so the
        # server is stopped here once the collector is gone.
        client=
        for _ in $(seq 1 200); do
          for child in $(cat "/proc/$mux_shell/task/$mux_shell/children" 2>/dev/null); do
            [[ "$(tr '\0' ' ' < "/proc/$child/cmdline" 2>/dev/null)" == "herdr --session $mux_session " ]] && client=$child
          done
          if [[ -n "$client" ]] && grep -q "surface_active=true" "$mux_internal_log" 2>/dev/null; then
            break
          fi
          sleep 0.05
        done
        [[ -n "$client" ]] || { echo "Owned herdr client did not attach" >&2; herdr --session "$mux_session" server stop; exit 2; }
        herdr --session "$mux_session" workspace focus w1 >>"$mux_output/mux-server.log" 2>&1 || true
        herdr --session "$mux_session" pane run "$mux_pane" "$herdr_collector" >>"$mux_output/mux-server.log" 2>&1 || {
          echo "Owned herdr pane run failed" >&2; herdr --session "$mux_session" server stop; exit 2;
        }
        # The collector is a bun process somewhere under the server (the pane shell execs it). Search every
        # descendant: a loaded host can take well over 10 s to start bun, and the attachment proof, not this
        # watcher, decides whether the ancestry is the one the receipt allows.
        collector=
        for _ in $(seq 1 600); do
          frontier=("$mux_server")
          while [[ "${#frontier[@]}" -gt 0 && -z "$collector" ]]; do
            next=()
            for parent in "${frontier[@]}"; do
              for child in $(cat "/proc/$parent/task/$parent/children" 2>/dev/null); do
                case "$(readlink "/proc/$child/exe" 2>/dev/null)" in */bun | */.bun-wrapped) collector=$child ;; esac
                next+=("$child")
              done
            done
            frontier=("${next[@]}")
          done
          [[ -n "$collector" ]] && break
          sleep 0.1
        done
        [[ -n "$collector" ]] || {
          echo "Owned herdr collector did not start under the server within 60 s; process tree:" >&2
          for stat in /proc/[0-9]*/stat; do read -r -a f < "$stat" 2>/dev/null && printf "%s %s %s\n" "${f[0]}" "${f[3]}" "${f[1]}" >&2; done
          herdr --session "$mux_session" server stop; exit 2;
        }
        collector_stat=()
        read -r -a collector_stat < "/proc/$collector/stat" 2>/dev/null || true
        printf 'herdr collector pid %s, parent %s\n' "$collector" "${collector_stat[3]:-}" \
          >>"$mux_output/mux-server.log"
        while [[ -d "/proc/$collector" ]]; do sleep 0.1; done
        herdr --session "$mux_session" server stop >>"$mux_output/mux-server.log" 2>&1
      ) 2>>"$mux_output/mux-server.log" &
      mux_watcher=$!
      PATH="${TERMINFO_LINK_RECORD:+$mux_output/link-recorder:}$PATH" herdr --session "$mux_session"
      wait "$mux_watcher" || { echo "Owned herdr collector watcher failed" >&2; exit 2; }
      wait "$mux_server"
      ;;
    zellij)
      # Zellij 0.46.0 (#38759): this shell's foreground client starts a daemonized server (`zellij --server <socket>`)
      # that runs the layout's one pane, the collector, as its direct child. close_on_exit ends the pane, then the
      # session and the client, when the collector exits. The config turns off the first-run tips and release notes,
      # which would otherwise cover the pane. ZELLIJ_SOCKET_DIR keeps the server socket inside this run's home, in a
      # directory named for the session: Zellij names the socket itself (contract_version_1/<hash>), and the mux receipt
      # requires the run id in its path (run f3026605 failed every row on that).
      # The config reaches Zellij through --config-dir, whose config.kdl links to the receipt's config file: with
      # --config <file>, Zellij 0.46.0 ignores the layout's pane command and opens the default shell instead, on the
      # host as in the container (#38759, run 9513c657: the collector never registered).
      unset TERM_PROGRAM TERM_PROGRAM_VERSION
      export XDG_CONFIG_HOME="$HOME/.config" ZELLIJ_SOCKET_DIR="$HOME/$mux_session-sockets" SHELL="$(command -v bash)"
      mkdir -m 700 "$ZELLIJ_SOCKET_DIR"
      zellij_config_content "${TERMINFO_MUX_PROFILE:-default}" > "$mux_config"
      mkdir "$mux_output/zellij-config"
      ln -s "$mux_config" "$mux_output/zellij-config/config.kdl"
      mux_layout="$mux_output/mux-layout.kdl"
      {
        # The server's own environment names no SHELL in the container (its log: "Cannot read SHELL env, falling back
        # to use /bin/sh") and the pane opened /bin/sh, not the collector; name bun by its resolved path.
        printf 'layout {\n    pane command="%s" close_on_exit=true {\n' "$(readlink -f "$(command -v bun)")"
        printf '        args "%s" "test" "--serve"\n' "$TERMINFO_RUNNER"
        printf '    }\n}\n'
      } > "$mux_layout"
      (
        # Record the one socket that appears under ZELLIJ_SOCKET_DIR once THIS shell's client starts the server;
        # the attachment proof then pairs the client with it and checks the server holds it.
        for _ in $(seq 1 600); do
          for socket in "$ZELLIJ_SOCKET_DIR"/*/*; do
            [[ -S "$socket" ]] || continue
            printf '%s\n' "$socket" > "$mux_output/mux-socket.txt"
            break 2
          done
          sleep 0.1
        done
        [[ -s "$mux_output/mux-socket.txt" ]] || {
          echo "Owned Zellij server socket was not created under $ZELLIJ_SOCKET_DIR within 60 s" >&2
          exit 2
        }
        # One process-tree snapshot 8 s in, inside the host's 15 s registration wait: if the layout's pane is not the
        # collector, this is the record of what ran instead. Processes exit while it reads /proc; those reads drop.
        sleep 8
        echo "Zellij process tree 8 s after the server socket appeared:"
        for stat in /proc/[0-9]*/stat; do
          pid=${stat#/proc/}; pid=${pid%/stat}
          IFS= read -r process_stat < "$stat" || continue
          read -ra fields <<< "${process_stat##*) }"
          printf '%s ppid=%s [%s]\n' "$pid" "${fields[1]:-}" "$(tr '\0' ' ' < "/proc/$pid/cmdline")"
        done 2>/dev/null
      ) >>"$mux_output/mux-server.log" 2>>"$mux_output/mux-server.log" &
      mux_watcher=$!
      zellij_log_dir="${TMPDIR:-/tmp}/zellij-$(id -u)/zellij-log"
      ( while :; do [[ -d "$zellij_log_dir" ]] && cp -r "$zellij_log_dir/." "$mux_output/zellij-log/" 2>/dev/null; sleep 1; done ) &
      zellij_log_mirror=$!
      mkdir -p "$mux_output/zellij-log"
      zellij --config-dir "$mux_output/zellij-config" --session "$mux_session" --new-session-with-layout "$mux_layout"
      kill "$zellij_log_mirror" 2>/dev/null
      wait "$mux_watcher" || { echo "Owned Zellij socket watcher failed" >&2; exit 2; }
      ;;
    *) echo "Unknown owned multiplexer: $TERMINFO_MUX_KIND" >&2; exit 2 ;;
  esac
  exit 0
fi

if [[ "${1:-}" == "--inside" ]]; then
  shift
  [[ -n "${TERMINFO_RUN_ID:-}" && -n "${TERMINFO_RUNNER:-}" && -n "${TERMINFO_TARGET_ID:-}" &&
     -n "${TERMINFO_TARGET_BINARY:-}" && -n "${TERMINFO_TARGET_VERSION:-}" &&
     -n "${TERMINFO_TARGET_PRESET:-}" && -n "${TERMINFO_CLIPBOARD_PROFILE:-}" ]] || {
    echo "Missing run, runner, target, preset, or clipboard profile metadata" >&2
    exit 2
  }
  verify_container_identity || exit 2
  [[ -r /out/host-measured.json && -w /out ]] || { echo "Missing writable single-run output mount" >&2; exit 2; }
  [[ "$TERMINFO_RUN_ID" == "$(jq -er .runId /out/host-measured.json)" ]] || {
    echo "Container run ID disagrees with host receipt" >&2
    exit 2
  }
  [[ "${TERMINFO_IMAGE_ID:-}" == "$(jq -er .runtime.imageId /out/host-measured.json)" ]] || {
    echo "Loaded image ID disagrees with host receipt" >&2
    exit 2
  }

  # Per-target descriptor (27874 launcher-target-family, @cto 1100603): ONE launcher mechanism, with
  # each app's command shape, version probe and XTVERSION answer named here by the image's own id.
  # The host passes these uniformly; the image's labels are the same values.
  target_id=$TERMINFO_TARGET_ID
  target_binary=$TERMINFO_TARGET_BINARY
  target_version=$TERMINFO_TARGET_VERSION
  target_preset=$TERMINFO_TARGET_PRESET
  target_source_url=${TERMINFO_TARGET_SOURCE_URL:-}
  target_source_sri=${TERMINFO_TARGET_SOURCE_SRI:-}
  target_source_archive=${TERMINFO_TARGET_SOURCE_ARCHIVE:-}
  target_source_kind=${TERMINFO_TARGET_SOURCE_KIND:-}
  target_source_nar_sri=${TERMINFO_TARGET_SOURCE_NAR_SRI:-}
  target_source_revision=${TERMINFO_TARGET_SOURCE_REVISION:-}
  target_launch_args=()
  target_command_lead=()
  target_clipboard_args=()
  # The rendering pin this target launches under, recorded in observed.json beside the locale and the
  # decoding (28752) so a run's context STATES it and an old run is told apart from a new one. Empty
  # means the terminal renders as it ships. (#28829)
  target_render_pin=
  target_xtversion_mode=
  target_xtversion_expect=
  # Pure bash: the image's runtime tools are a measured set and an unlisted dependency is a
  # missing tool, not an assumption to make (@cto 1100603 named no new tool).
  parse_version() {
    local line
    IFS= read -r line
    printf '%s\n' "${line##* }"
  }
  case "$target_id" in
    kitty)
      target_launch_args=(--config NONE --class "terminfo-$target_id-container-daemon"
        -o remember_window_size=no -o initial_window_width=800 -o initial_window_height=600
        -o 'font_family=JetBrains Mono' -o font_size=16
        -o allow_remote_control=socket-only --listen-on "unix:/out/kitty-${TERMINFO_RUN_ID}.sock")
      # The scrolled overlay covers the last pixels of the calibrated grid.
      # Keep the exact whole-row comparison and record the isolated launch.
      if [[ "$target_version" == 0.51.1 && "$target_preset" == current &&
            "$TERMINFO_CLIPBOARD_PROFILE" == default && -z "${TERMINFO_MUX_KIND:-}" &&
            "${TERMINFO_PROBE_IDS:-}" == '["scrollback.viewport-hold-output"]' ]]; then
        target_launch_args+=(-o scrollbar=never)
        target_render_pin=scrollbar-never
      fi
      # Retain commands received by the outer Kitty in the existing daemon.log. A mux run always
      # asks for the trace; a direct run asks for it explicitly through TERMINFO_DUMP_COMMANDS=1,
      # so the #33630 gate can read what the outer terminal received with no multiplexer between
      # the sequence and the terminal.
      if [[ -n "${TERMINFO_MUX_KIND:-}" || "${TERMINFO_DUMP_COMMANDS:-}" == 1 ]]; then
        target_launch_args+=(--dump-commands)
      fi
      # #34529 Piece 50 step 4: retain Kitty's raw child-PTY bytes ONLY for editing.decrqcra
      # inside screen or tmux (or a direct Kitty control run opting in via TERMINFO_DUMP_COMMANDS=1).
      # File is mode 0600 (closed to others), deleted by nobody; only length and SHA-256 go in the record.
      if [[ "${TERMINFO_MUX_KIND:-}" == screen || "${TERMINFO_MUX_KIND:-}" == tmux ||
            ( -z "${TERMINFO_MUX_KIND:-}" && "${TERMINFO_DUMP_COMMANDS:-}" == 1 ) ]] &&
         jq -e 'type == "array" and index("editing.decrqcra") != null' <<<"${TERMINFO_PROBE_IDS:-null}" >/dev/null; then
        : > /out/kitty-bytes.bin
        chmod 600 /out/kitty-bytes.bin
        target_launch_args+=(--dump-bytes /out/kitty-bytes.bin)
        export TERMINFO_KITTY_DUMP_BYTES=/out/kitty-bytes.bin
      fi
      # Who answers a question for the background color inside a multiplexer? A color of this run's own tells: only this
      # Kitty has it. The color stack rows go with it, also when they run alone; any other selection keeps Kitty's black.
      if [[ -n "${TERMINFO_MUX_KIND:-}" ]] && jq -e 'type == "array" and length > 0 and
            all(IN("extensions.osc11-bg-color", "modes.xtpushcolors", "modes.xtpopcolors"))' \
            <<<"${TERMINFO_PROBE_IDS:-null}" >/dev/null; then
        target_launch_args+=(-o background=#102a43)
        target_render_pin=background-102a43
        export TERMINFO_OUTER_BACKGROUND=1010/2a2a/4343
      fi
      # kitty --version prints one line, "kitty 0.49.2 created by Kovid Goyal": the version is the
      # SECOND word, so the default last-word parse would read "Goyal" and refuse the run (27929 D1).
      parse_version() {
        local line
        IFS= read -r line
        line=${line#kitty }
        printf '%s\n' "${line%% *}"
      }
      target_xtversion_mode=require
      target_xtversion_expect="kitty($target_version)"
      ;;
    xterm)
      # `-u8` is this terminal's declared UTF-8 mode (it implies wide characters), and it cannot stand
      # in for a locale: MEASURED on xterm 411 (2026-10-13), `-u8` under LC_ALL=C still advanced the
      # cursor TWO cells for a two-byte character (ISO-8859-1), while under LC_ALL=C.UTF-8 it advanced
      # ONE. The LOCALE is the load-bearing pin; the flag is the declaration beside it. Without that
      # locale the plain-written expected frame of a charsets row painted a DIFFERENT string from the
      # claim ("q" + U+2500 + "q" became "q" + U+00E2 + "q"), so the row could never match (#28752),
      # and a run now MEASURES the decoding it got (collector.utf8Decoding) instead of assuming the
      # pin took.
      # Rendering is PINNED so that a repaint is byte-exact (#28829). With Xft antialiasing on, a
      # plainly painted frame carries one extra partial-coverage edge pixel relative to the same
      # frame reached by an edit sequence, so the exact-digest oracle reads a one-pixel residual
      # and cannot classify the row (xterm/linux editing.decdc, editing.decic, editing.sl). Turning
      # antialiasing off makes the target frame byte-identical to the expected frame — measured
      # locally on xterm 411 + DejaVu Sans Mono 16 at window 1304x814: AA on 1 px differing at
      # (28,76), AA off 0 px. Exact equality only: no tolerance, no similarity (CTO ruling #28752).
      # A No for ligatures needs a font that has them. Only a run of that test alone takes JetBrains Mono, whose
      # ligatures prepare_font_control proves; every other xterm picture keeps its font.
      xterm_font='DejaVu Sans Mono'
      [[ "${TERMINFO_PROBE_IDS:-}" != '["extensions.font-ligatures"]' ]] || xterm_font='JetBrains Mono'
      target_launch_args=(-name "terminfo-$target_id-container-daemon" -u8 -fa "$xterm_font"
        -fs 16 -geometry 100x30 -xrm 'Xft.antialias: false'
        -xrm "$xterm_viewport_override")
      target_command_lead=(-e)
      target_render_pin=xft-antialias-off,viewport-keys-shift-home-end
      parse_version() {
        local line
        IFS= read -r line
        line=${line#XTerm(}
        printf '%s\n' "${line%)}"
      }
      # Measured 2026-10-07 in xterm-visual-default-image: XTVERSION "XTerm(411)", DA1 "?64;...".
      target_xtversion_mode=require
      target_xtversion_expect="XTerm($target_version)"
      if [[ "$target_preset" == trace ]]; then
        [[ "${TERMINFO_XTERM_TRACE_BUILD:-}" == 1 ]] || {
          echo "xterm trace preset requires the --enable-trace control image (TERMINFO_XTERM_TRACE_BUILD=1)" >&2
          exit 2
        }
        [[ -n "${TERMINFO_NON_DEFAULT_SETTING_DECLARATION:-}" ]] || {
          echo "xterm trace preset requires its nonDefaultSetting declaration" >&2
          exit 2
        }
        jq -e 'type == "array" and index("--enable-trace") != null' <<<"${TERMINFO_XTERM_CONFIGURE_FLAGS:-null}" >/dev/null || {
          echo "xterm trace preset requires TERMINFO_XTERM_CONFIGURE_FLAGS including --enable-trace" >&2
          exit 2
        }
        TERMINFO_NON_DEFAULT_SETTING=$(jq -c --arg flags "$TERMINFO_XTERM_CONFIGURE_FLAGS" \
          '. + {launchEvidence: "\(.setting) = \(.value), configureFlags = \($flags)"}' \
          <<<"$TERMINFO_NON_DEFAULT_SETTING_DECLARATION")
        export TERMINFO_NON_DEFAULT_SETTING
        non_default_setting_consumed=1
      fi
      ;;
    ghostty)
      # A forced --title ignores application title sequences, including OSC 7's title fallback.
      # The existing PID/window ownership receipt identifies the window without overriding its title.
      # Rendering is PINNED and recorded like xterm's (#28829, #31331): FreeType monochrome turns
      # antialiasing off, so a plainly painted frame cannot carry edge pixels an edited one lacks; the
      # padding is set to ghostty's shipped 2x2, unbalanced, so the grid origin no longer rides on a
      # default. `ghostty +validate-config` accepts these four values and refuses a bad one
      # (2026-11-17). The pin alone proves no grid registration; #31328 owns that.
      target_launch_args=(--font-family='JetBrains Mono' --font-size=16 --window-decoration=none
        --freetype-load-flags=monochrome
        --window-padding-x=2 --window-padding-y=2 --window-padding-balance=false)
      target_command_lead=(-e)
      target_render_pin=freetype-monochrome,padding-2x2-unbalanced
      # The overlay covered the next calibration corner after Page Up (#37276). Isolate
      # the five history rows and the picture that verifies the final calibration renewal.
      if [[ "$target_version" == 1.4.0 && "${TERMINFO_CLIPBOARD_PROFILE:-}" == default &&
            -z "${TERMINFO_MUX_KIND:-}" &&
            "${TERMINFO_PROBE_IDS:-}" == '["scrollback.accumulate","scrollback.total-lines","scrollback.alt-screen","scrollback.viewport-hold-output","erase.screen.scrollback","sgr.bold"]' ]]; then
        target_launch_args+=(--scrollbar=never)
        target_render_pin+=,scrollbar-never
      fi
      # Measured 2026-10-07 in ghostty-visual-default-image: XTVERSION "ghostty 1.3.1", DA1 "?62;...".
      target_xtversion_mode=require
      target_xtversion_expect="ghostty $target_version"
      ;;
    wezterm)
      # --config-file is a Lua chunk: /dev/null returns nil, which wezterm reports as a
      # "Configuration Error" and renders as a second owned window. One empty table is a valid
      # config with nothing in it. Measured 2026-10-07 in wezterm-visual-default-image:
      # --config-file /dev/null -> 2 visible owned windows, `return {}` -> exactly 1. (27892)
      printf 'return {}\n' > "$HOME/wezterm-config.lua"
      # #44175 (@cto bad6bc50): the setting comes only from packages/admin/src/non-default-settings.json, which the
      # host hands in as TERMINFO_NON_DEFAULT_SETTING_DECLARATION; the config line is generated from it, never typed.
      if [[ -n "${TERMINFO_NON_DEFAULT_SETTING_DECLARATION:-}" ]]; then
        jq -r '"return { \(.setting) = \(.value) }"' <<<"$TERMINFO_NON_DEFAULT_SETTING_DECLARATION" > "$HOME/wezterm-config.lua"
        non_default_setting_consumed=1
      elif [[ "$target_version" == "0-unstable-2026-12-10" && -z "${TERMINFO_MUX_KIND:-}" &&
              "${TERMINFO_PROBE_IDS:-}" =~ \"extensions\.(osc133-[abcdp]|semantic-prompts)\" ]]; then
        mkdir -p /out/wezterm-zones
        chmod 700 /out/wezterm-zones
        export TERMINFO_WEZTERM_ZONES_DIR=/out/wezterm-zones
        write_wezterm_zones_config "$HOME/wezterm-config.lua"
        cp "$HOME/wezterm-config.lua" /out/wezterm-config.lua
        chmod 600 /out/wezterm-config.lua
        export TERMINFO_WEZTERM_ZONES_CONFIG=/out/wezterm-config.lua
      fi
      TERMINFO_OUTER_CONFIG_SHA256=$(sha256sum "$HOME/wezterm-config.lua" | cut -d ' ' -f 1)
      export TERMINFO_OUTER_CONFIG_SHA256
      if [[ -n "${TERMINFO_WEZTERM_ZONES_CONFIG:-}" ]]; then
        export TERMINFO_WEZTERM_ZONES_CONFIG_SHA256="$TERMINFO_OUTER_CONFIG_SHA256"
      fi
      target_launch_args=(--config-file "$HOME/wezterm-config.lua" --config log_unknown_escape_sequences=true)
      target_command_lead=(start --)
      # Measured 2026-10-07: with libglvnd on LD_LIBRARY_PATH and __EGL_VENDOR_LIBRARY_DIRS pointing
      # at mesa's egl_vendor.d the image opens exactly one owned window under software EGL, so the
      # raw XTVERSION answer is recorded and named; promoted to require/forbid once its exact
      # expected answer is measured through the apparatus. (27874)
      target_xtversion_mode=record
      ;;
    alacritty)
      # Alacritty's log names each OSC its parser has no handler for, and app-semantic-state.ts reads those lines
      # from daemon.log. They are Debug lines of the parser's crate, so the launch asks for both (#34529).
      target_launch_args=(-vv --option 'font.normal.family="JetBrains Mono"')
      export ALACRITTY_EXTRA_LOG_TARGETS=vte
      target_command_lead=(-e)
      # Measured 2026-10-07: alacritty resolves the run user from USER/HOME/SHELL before its passwd
      # fallback, and refuses with `pw not found` only when that lookup fails. No passwd entry for
      # the run uid exists in the image - the image's own baked entry is gone - so the LAUNCHER
      # generates one and mounts it read-only (see the run-user block below). The raw XTVERSION
      # answer is recorded and named; promoted to require/forbid once its exact expected answer is
      # measured through the apparatus. (27874)
      target_xtversion_mode=record
      ;;
    *) echo "Unknown target id: $target_id" >&2; exit 2 ;;
  esac
  if [[ -n "${TERMINFO_NON_DEFAULT_SETTING_DECLARATION:-}" ]]; then
    [[ "${non_default_setting_consumed:-}" == 1 ]] || {
      echo "non-default setting declared for $target_id but its launch case never applied it" >&2
      exit 2
    }
    # The collector records this as the run's nonDefaultSetting, with the config text as its launch evidence.
    if [[ -z "${TERMINFO_NON_DEFAULT_SETTING:-}" ]]; then
      TERMINFO_NON_DEFAULT_SETTING=$(jq -c --rawfile evidence "$HOME/wezterm-config.lua" '. + {launchEvidence: $evidence}' \
        <<<"$TERMINFO_NON_DEFAULT_SETTING_DECLARATION")
      export TERMINFO_NON_DEFAULT_SETTING
    fi
  fi

  case "$TERMINFO_CLIPBOARD_PROFILE" in
    default)
      clipboard_permissions='clipboard: read=default,write=default'
      ;;
    allow)
      # Each terminal's own read-allowed setting, read from its pinned version (issue 33119, @cto 53ee5175). The same
      # args are CLIPBOARD_ALLOW_ARGS in packages/terminfo.dev/src/linux-clipboard.ts, which re-reads the live argv;
      # clipboard-allow-args.test.ts keeps the two equal. WezTerm has no such setting: it runs as it is, with the
      # fixture, and its result is measured, never declared.
      case "$target_id" in
        kitty) target_clipboard_args=(-o 'clipboard_control=write-clipboard read-clipboard') ;;
        ghostty) target_clipboard_args=('--clipboard-read=allow') ;;
        alacritty) target_clipboard_args=(-o 'terminal.osc52="CopyPaste"') ;;
        xterm) target_clipboard_args=(-xrm '*disallowedWindowOps: GetChecksum,GetIconTitle,GetWinTitle,SetXprop') ;;
        wezterm) target_clipboard_args=() ;;
        *)
          echo "$target_id: clipboard profile allow has no declared control on this target" >&2
          exit 2
          ;;
      esac
      if [[ "$target_id" == wezterm ]]; then
        clipboard_permissions='clipboard: read=no-setting,write=allow'
      else
        clipboard_permissions='clipboard: read=allow,write=allow'
      fi
      ;;
    deny-read)
      if [[ "$target_id" != kitty ]]; then
        echo "$target_id: clipboard profile $TERMINFO_CLIPBOARD_PROFILE has no declared control on this target" >&2
        exit 2
      fi
      target_clipboard_args=(-o 'clipboard_control=write-clipboard')
      clipboard_permissions='clipboard: read=deny,write=allow'
      ;;
    *) echo "Unknown clipboard profile: $TERMINFO_CLIPBOARD_PROFILE" >&2; exit 2 ;;
  esac

  validate_host_metadata /out/host-measured.json
  [[ -d "$HOME" && -w "$HOME" ]] || { echo "HOME is not a writable private tmpfs" >&2; exit 2; }

  bun "$TERMINFO_RUNNER" --help >/out/import-smoke.txt 2>/out/import-smoke.err || {
    echo "Frozen runner import smoke failed" >&2
    cat /out/import-smoke.err >&2
    exit 2
  }
  selected_ids=${TERMINFO_PROBE_IDS-null}
  jq -e --argjson ids "$selected_ids" '(.selectedIDs // null) == $ids' /out/host-measured.json >/dev/null || {
    echo "Container probe selection disagrees with host receipt" >&2; exit 2;
  }
  runner_dir=$(dirname "$TERMINFO_RUNNER")
  build_receipt="$runner_dir/terminfo.bundle.receipt.json"
  [[ -r "$build_receipt" ]] || { echo "Frozen CLI build receipt is missing" >&2; exit 2; }
  runner_sha=$(sha256sum "$TERMINFO_RUNNER" | cut -d ' ' -f 1)
  receipt_sha=$(sha256sum "$build_receipt" | cut -d ' ' -f 1)
  jq -e --arg runner "$runner_sha" --arg receipt "$receipt_sha" \
    '.runnerArtifact.frozenRunnerSha256 == $runner and .runnerArtifact.buildReceiptSha256 == $receipt and
     .runnerArtifact.build.probeHash == .runtime.suiteHash and
     .runnerArtifact.build.collectorRevision == .runtime.sourceRevision' \
    /out/host-measured.json >/dev/null || {
    echo "Frozen collector differs from host build receipt" >&2; exit 2;
  }
  # This is the declared invocation. Nixpkgs may wrap it and exec another ELF.
  sha256sum "$target_binary" | tee /out/invocation.sha256
  case "$target_source_archive" in
    "")
      echo "$target_id: no source archive; source proof unavailable" >&2
      exit 2
      ;;
  esac
  # The proof is NAMED by its kind (@cto 2026-10-06, 27892): absent means the flat upstream archive at
  # url; "derived-source-tree" means a tar built from the upstream tree, which must also carry the tree
  # hash nix pinned and the revision it came from. An unknown kind, or a derived tree without them, is
  # refused by name rather than described with a plausible source.
  case "$target_source_kind" in
    ""|derived-source-tree) ;;
    *) echo "$target_id: unknown source proof kind $target_source_kind" >&2; exit 2 ;;
  esac
  if [[ "$target_source_kind" == derived-source-tree ]]; then
    [[ "$target_source_nar_sri" == sha256-* && -n "$target_source_revision" ]] || {
      echo "$target_id: derived source tree lacks a pinned revision or tree hash; source proof unavailable" >&2
      exit 2
    }
  fi
  sha256sum "$target_source_archive" | tee /out/source-archive.sha256
  read -r source_sha source_path < /out/source-archive.sha256
  verify_source_archive_hash "$source_sha" "$target_source_sri" "Loaded $target_id source" || exit 2
  case "$target_id" in
    xterm) "$target_binary" -version ;;
    *) "$target_binary" --version ;;
  esac 2>/dev/null | tee /out/executable-version.txt
  actual_version=$(parse_version < /out/executable-version.txt)
  [[ "$actual_version" == "$target_version" ]] || {
    echo "Loaded $target_id version $actual_version is not declared $target_version" >&2
    exit 2
  }
  # The receipts record the version the executable REPORTS, never a whole build report: ghostty
  # answers --version with a multi-line report naming its Zig, GTK and libadwaita versions, and the
  # run parser admits exactly ONE version token equal to target.version, so a report carrying
  # several numbers is refused by name. The line kept is the one parse_version reads, and the full
  # report stays in /out/executable-version.txt and in the app's own daemon log.
  executable_version=$(head -n 1 /out/executable-version.txt)
  if needs_emoji_fontconfig "$target_id" "${TERMINFO_MUX_KIND:-}" "$selected_ids"; then
    activate_emoji_fontconfig /out || exit 2
    primary_font='JetBrains Mono'
    [[ "$target_id" != xterm ]] || primary_font='DejaVu Sans Mono'
    {
      fc-match -f '%{family} | %{file}\n' "$primary_font"
      jq -r '"emoji: \(.family) \(.version) | \(.path) (\(.sha256))"' /out/emoji-font.json
    } > /out/font.txt
  fi
  if [[ -z "${TERMINFO_EMOJI_FONT:-}" ]]; then
    case "$target_id:${xterm_font:-}" in
      kitty:*|ghostty:*|alacritty:*|xterm:'JetBrains Mono')
        prepare_font_control /out 'JetBrains Mono' "${target_launch_args[@]}" ;;
      *) fc-match -f '%{family} | %{file}\n' 'DejaVu Sans Mono' > /out/font.txt ;;
    esac
  fi

  xvfb_pid=
  focus_helper_pid=
  helper_pid=
  session_bus_pid=
  notify_recorder_pid=
  portal_pid=
  portal_gtk_pid=
  primary_helper_pid=
  daemon_pid=
  collector_pid=
  batch_status=
  cleanup() {
    local status=$?
    trap - EXIT
    record_teardown_witness "$status" "${batch_status:-}" "$daemon_pid" "$xvfb_pid" "$collector_pid" || true
    stop_owned_processes "$daemon_pid" "$focus_helper_pid" "$helper_pid" "$primary_helper_pid" "$notify_recorder_pid" "$xvfb_pid" "$collector_pid"
    stop_owned_processes "${portal_pid:-}" "${portal_gtk_pid:-}"
    # The bus stops after its recorder, so a recorder stopped by SIGTERM never reads a closed bus as fatal.
    stop_owned_processes "$session_bus_pid"
    exit "$status"
  }
  trap cleanup EXIT

  # xterm 411 -fs 16 -geometry 100x30 measures 1304x814. 1024x768 clips xwd to
  # 1024x768x4 = 3145728 bytes, which 28580 read as a 3 MiB capture buffer.
  Xvfb -displayfd 3 -screen 0 1920x1080x24 +extension GLX +extension XTEST +render -noreset -nolisten tcp \
    3>"$HOME/display-number" >/out/xvfb.log 2>&1 &
  xvfb_pid=$!
  for _ in $(seq 1 100); do
    [[ -s "$HOME/display-number" ]] && break
    kill -0 "$xvfb_pid" 2>/dev/null || { cat /out/xvfb.log >&2; exit 2; }
    sleep 0.1
  done
  [[ -s "$HOME/display-number" ]] || { echo "Xvfb display allocation timed out" >&2; exit 2; }
  chmod 600 "$HOME/display-number"
  read -r display_number <"$HOME/display-number"
  export DISPLAY=":$display_number"
  export XDG_CACHE_HOME="$HOME/.cache"
  xdpyinfo > /out/xdpyinfo.txt
  grep -Eiq '(^|[[:space:]])XTEST([[:space:]]|$)' /out/xdpyinfo.txt || {
    echo "DISPLAY lacks the XTEST extension; start Xvfb with +extension XTEST" >&2
    exit 2
  }
  glxinfo -B > /out/glxinfo.txt
  grep -Eiq 'llvmpipe' /out/glxinfo.txt || {
    echo "GL renderer is not llvmpipe; run invalid" >&2
    exit 2
  }

  # The focus witness needs a second window (#33305): a GTK terminal reports no focus change when
  # focus moves to the display root, so the arm moves focus to this owned helper and back. It is
  # mapped here, before the app under test, in the bottom-right corner of the screen, and it dies
  # with the display. Its pid and window id are in the receipt, and the input adapter refuses the
  # run if its rectangle ever intersects the owned window's.
  focus_helper_pid=
  focus_helper_window=
  focus_helper_geometry=
  xterm -geometry 20x3-0-0 -e sleep 36000 > /out/focus-helper.log 2>&1 &
  focus_helper_pid=$!
  for _ in $(seq 1 100); do
    kill -0 "$focus_helper_pid" 2>/dev/null || {
      echo "Owned focus helper exited before it mapped" >&2
      cat /out/focus-helper.log >&2
      exit 2
    }
    # `xdotool search` exits 1 until the window exists; under `set -e` a bare assignment from that
    # pipeline killed the run on its first attempt (33305 App run 2026-11-11T05-48Z, exit 1 with an
    # empty helper log). The loop is the wait: swallow "not mapped yet" and let it retry.
    focus_helper_window=$(xdotool search --onlyvisible --pid "$focus_helper_pid" 2>/dev/null | tail -n 1 || true)
    [[ -n "$focus_helper_window" ]] && break
    sleep 0.1
  done
  if [[ -z "$focus_helper_window" ]]; then
    echo "Owned focus helper window never mapped; the focus witness has no second window" >&2
    cat /out/focus-helper.log >&2
    exit 2
  fi
  focus_helper_geometry=$(xdotool getwindowgeometry "$focus_helper_window" | tr '\n' ' ')
  chmod 600 /out/focus-helper.log
  export TERMINFO_FOCUS_HELPER_WINDOW="$focus_helper_window"
  export TERMINFO_FOCUS_HELPER_PID="$focus_helper_pid"

  baseline_path="$HOME/clipboard-baseline.txt"
  printf 'terminfo-owned-clipboard-%s' "$TERMINFO_RUN_ID" > "$baseline_path"
  chmod 600 "$baseline_path"
  baseline_sha=$(sha256sum "$baseline_path" | cut -d ' ' -f 1)
  xclip_binary=$(readlink -f "$(command -v xclip)")
  xclip_sha=$(sha256sum "$xclip_binary" | cut -d ' ' -f 1)
  xclip -quiet -selection clipboard -in "$baseline_path" </dev/null >/out/xclip-owner.log 2>&1 &
  helper_pid=$!
  for _ in $(seq 1 100); do
    kill -0 "$helper_pid" 2>/dev/null || { cat /out/xclip-owner.log >&2; exit 2; }
    if timeout 1 xclip -selection clipboard -out > "$HOME/clipboard-initial-read.txt" 2>/out/xclip-initial-read.err &&
       cmp -s "$baseline_path" "$HOME/clipboard-initial-read.txt"; then
      break
    fi
    sleep 0.1
  done
  [[ -r "$HOME/clipboard-initial-read.txt" &&
     "$(sha256sum "$HOME/clipboard-initial-read.txt" | cut -d ' ' -f 1)" == "$baseline_sha" ]] || {
    echo "Owned xclip baseline did not survive independent clipboard read" >&2
    cat /out/xclip-owner.log /out/xclip-initial-read.err >&2
    exit 2
  }
  initial_read_sha=$(sha256sum "$HOME/clipboard-initial-read.txt" | cut -d ' ' -f 1)

  # One private session bus per run (#33053, @cto c6ba9dbb + 7b8360fe): this run starts and stops it as a child,
  # and the Notify recorder holds org.freedesktop.Notifications and writes its receipt BEFORE the terminal starts.
  # The config is named explicitly from the loaded dbus package: Nixpkgs' `dbus-daemon --session` reads the compiled
  # path /etc/dbus-1/session.conf, outside the package. The terminal inherits DBUS_SESSION_BUS_ADDRESS, which the collector records as
  # collector.sessionBus (readSessionBus, app-semantic-state.ts).
  session_bus_socket=/tmp/terminfo-session-bus
  session_bus_binary=$(readlink -f "$(command -v dbus-daemon)")
  session_bus_config="${session_bus_binary%/bin/dbus-daemon}/share/dbus-1/session.conf"
  [[ -r "$session_bus_config" ]] || {
    echo "dbus-daemon $session_bus_binary has no session config at $session_bus_config" >&2; exit 2;
  }
  [[ ! -e "$session_bus_socket" ]] || {
    echo "Session bus socket $session_bus_socket already exists; this run did not start it" >&2; exit 2;
  }
  "$session_bus_binary" --config-file="$session_bus_config" --nofork --address="unix:path=$session_bus_socket" \
    --print-address=3 3>"$HOME/session-bus-address" </dev/null >/out/dbus-daemon.log 2>&1 &
  session_bus_pid=$!
  for _ in $(seq 1 100); do
    [[ -s "$HOME/session-bus-address" && -z "$(tail -c 1 "$HOME/session-bus-address")" ]] && break
    kill -0 "$session_bus_pid" 2>/dev/null || {
      echo "dbus-daemon exited before printing its address" >&2; cat /out/dbus-daemon.log >&2; exit 2;
    }
    sleep 0.1
  done
  [[ -s "$HOME/session-bus-address" && -z "$(tail -c 1 "$HOME/session-bus-address")" ]] || {
    echo "dbus-daemon did not print its address within 10s" >&2; cat /out/dbus-daemon.log >&2; exit 2;
  }
  read -r session_bus_address <"$HOME/session-bus-address"
  [[ "$session_bus_address" == "unix:path=$session_bus_socket,"* ]] || {
    echo "dbus-daemon printed $session_bus_address, not the requested unix:path=$session_bus_socket" >&2; exit 2;
  }
  notify_recorder="$runner_dir/linux-notify-recorder.ts"
  [[ -r "$notify_recorder" ]] || { echo "Frozen runner lacks the Notify recorder $notify_recorder" >&2; exit 2; }
  notification_record=/out/notifications.jsonl
  export TERMINFO_NOTIFICATION_FIXTURE_RECEIPT=/out/notification-fixture.json
  [[ ! -e "$notification_record" && ! -e "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" ]] || {
    echo "Notify record or receipt already exists before this run's recorder started" >&2; exit 2;
  }
  bun --no-env-file "$notify_recorder" --address "$session_bus_address" --record "$notification_record" \
    --receipt "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" </dev/null >/out/notify-recorder.log 2>&1 &
  notify_recorder_pid=$!
  for _ in $(seq 1 100); do
    [[ -s "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" ]] && break
    kill -0 "$notify_recorder_pid" 2>/dev/null || {
      echo "Notify recorder exited before holding org.freedesktop.Notifications" >&2
      cat /out/notify-recorder.log >&2
      exit 2
    }
    sleep 0.1
  done
  [[ -s "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" ]] || {
    echo "Notify recorder wrote no receipt within 10s; the terminal is not started" >&2
    cat /out/notify-recorder.log >&2
    exit 2
  }
  jq -e --arg address "$session_bus_address" --argjson pid "$notify_recorder_pid" --arg record "$notification_record" \
    '.schema == "terminfo-notify-recorder-receipt/1" and .owned == true and
     .name == "org.freedesktop.Notifications" and .address == $address and .pid == $pid and .recordPath == $record' \
    "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" >/dev/null || {
    echo "Notify recorder receipt does not name this run's bus, recorder PID and record" >&2
    cat "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" >&2
    exit 2
  }
  export DBUS_SESSION_BUS_ADDRESS="$session_bus_address"
  # Written here, before the terminal launch below: the name is held and the receipt verified, so the record says so.
  jq -n --arg run "$TERMINFO_RUN_ID" --arg address "$session_bus_address" --arg verifiedAt "$(date -u +%FT%T.%3NZ)" \
    --argjson daemonPid "$session_bus_pid" --arg daemonPath "$session_bus_binary" \
    --arg daemonSha "$(sha256sum "$session_bus_binary" | cut -d ' ' -f 1)" \
    --arg configPath "$session_bus_config" --arg configSha "$(sha256sum "$session_bus_config" | cut -d ' ' -f 1)" \
    --argjson recorderPid "$notify_recorder_pid" --arg recorderPath "$notify_recorder" \
    --arg recorderSha "$(sha256sum "$notify_recorder" | cut -d ' ' -f 1)" \
    --arg receiptPath "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" \
    --arg receiptSha "$(sha256sum "$TERMINFO_NOTIFICATION_FIXTURE_RECEIPT" | cut -d ' ' -f 1)" \
    --arg record "$notification_record" \
    '{schemaVersion:1,runId:$run,address:$address,
      daemon:{pid:$daemonPid,executable:{path:$daemonPath,sha256:$daemonSha},config:{path:$configPath,sha256:$configSha}},
      recorder:{pid:$recorderPid,script:{path:$recorderPath,sha256:$recorderSha},
        receipt:{path:$receiptPath,sha256:$receiptSha},record:$record},
      nameHeldBeforeTerminal:true,verifiedAt:$verifiedAt}' > /out/session-bus.json
  chmod 600 /out/session-bus.json

  # Mode 2031 reports a switch of the desktop between light and dark, and terminals read that setting from the desktop
  # portal (#34529, @cpo/term 00cda484). Only a run that names the row starts one, on this run's own bus. The portal
  # reads the setting from a file in this container's HOME, and the row's test switches it by rewriting that file.
  if [[ "${selected_ids-null}" == *'"modes.color-scheme-reporting"'* && -n "${TERMINFO_PORTAL_GTK:-}" && "${TERMINFO_MUX_KIND:-}" != screen && "${TERMINFO_DUMP_COMMANDS:-}" != 1 ]]; then
    portal_home="$HOME/portal"
    export TERMINFO_COLOR_SCHEME_FILE="$portal_home/glib-2.0/settings/keyfile"
    mkdir -p "$portal_home/portals" "${TERMINFO_COLOR_SCHEME_FILE%/*}"
    cp "$TERMINFO_PORTAL_GTK/share/xdg-desktop-portal/portals/gtk.portal" "$portal_home/portals/"
    printf '[preferred]\ndefault=none\norg.freedesktop.impl.portal.Settings=gtk\n' > "$portal_home/portals/portals.conf"
    printf "[org/gnome/desktop/interface]\ncolor-scheme='prefer-light'\n" > "$TERMINFO_COLOR_SCHEME_FILE"
    portal_owner() {
      dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
        org.freedesktop.DBus.GetNameOwner "string:$1" >/dev/null 2>&1
    }
    portal_wait() {
      local name="$1" pid="$2" log="$3"
      for _ in $(seq 1 100); do
        portal_owner "$name" && return 0
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.1
      done
      echo "The desktop portal did not take the name $name" >&2; cat "$log" >&2; exit 2
    }
    XDG_CONFIG_HOME="$portal_home" GSETTINGS_BACKEND=keyfile \
      "$TERMINFO_PORTAL_GTK/libexec/xdg-desktop-portal-gtk" --verbose </dev/null >/out/portal-gtk.log 2>&1 &
    portal_gtk_pid=$!
    portal_wait org.freedesktop.impl.portal.desktop.gtk "$portal_gtk_pid" /out/portal-gtk.log
    XDG_CONFIG_HOME="$portal_home" XDG_DESKTOP_PORTAL_DIR="$portal_home/portals" \
      "$TERMINFO_PORTAL" --verbose </dev/null >/out/portal.log 2>&1 &
    portal_pid=$!
    portal_wait org.freedesktop.portal.Desktop "$portal_pid" /out/portal.log
    dbus-send --session --print-reply --dest=org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop \
      org.freedesktop.portal.Settings.Read string:org.freedesktop.appearance string:color-scheme \
      > /out/portal-setting.txt 2>&1 || { echo "The desktop portal answers no color scheme" >&2; cat /out/portal-setting.txt /out/portal.log >&2; exit 2; }
    grep -q 'uint32 2' /out/portal-setting.txt || {
      echo "The desktop portal does not say light at the start" >&2; cat /out/portal-setting.txt >&2; exit 2;
    }
    # Kitty reports whether its own background is dark, and that follows the desktop only once its user has saved a dark
    # and a light theme (https://sw.kovidgoyal.net/kitty/kittens/themes/, "Change color themes automatically"). It
    # ignores both files under --config NONE, so this run starts it on a config folder of its own with an empty config.
    if [[ "$target_id" == kitty ]]; then
      [[ "${target_launch_args[0]} ${target_launch_args[1]}" == "--config NONE" && ! -e "$HOME/.config/kitty" ]] || {
        echo "Kitty's config folder is not this run's own" >&2; exit 2;
      }
      mkdir -p "$HOME/.config/kitty"
      : > "$HOME/.config/kitty/kitty.conf"
      printf 'background #000000\nforeground #dddddd\n' > "$HOME/.config/kitty/dark-theme.auto.conf"
      printf 'background #ffffff\nforeground #000000\n' > "$HOME/.config/kitty/light-theme.auto.conf"
      cp "$HOME/.config/kitty/"*-theme.auto.conf /out/
      # The run records both files as its setting, by the names that lie in that folder; the collector refuses the run
      # when they are not the declared ones.
      theme_files=$(cd "$HOME/.config/kitty" && printf '%s\n' *-theme.auto.conf | jq -Rrs 'split("\n") | map(select(. != "")) | join(" and ")')
      TERMINFO_NON_DEFAULT_SETTING=$(jq -c --arg files "$theme_files" '. + {launchEvidence: "\(.setting) = \($files)"}' \
        <<<"$TERMINFO_THEME_FILES_DECLARATION")
      export TERMINFO_NON_DEFAULT_SETTING
      # Around a multiplexer the setting is Kitty's, not the multiplexer's: the row records it, its result doesn't.
      if [[ -n "${TERMINFO_MUX_KIND:-}" ]]; then
        TERMINFO_OUTER_COLOR_SCHEME_SETTING="Kitty: $(jq -r .launchEvidence <<<"$TERMINFO_NON_DEFAULT_SETTING")"
        export TERMINFO_OUTER_COLOR_SCHEME_SETTING
        unset TERMINFO_NON_DEFAULT_SETTING
      fi
      target_launch_args=("${target_launch_args[@]:2}")
      target_render_pin=dark-and-light-theme-files
    fi
    # Ghostty 1.4.0 reports "light" on every scheme switch unless two themes are configured (Config.zig:4550-4590,
    # 4758-4771; Termio.zig:785-797). Set it ONLY in a single-row Ghostty run holding ONLY modes.color-scheme-reporting
    # so no other row runs with a changed theme (#34529 Piece 123 pt 1).
    if [[ "$target_id" == ghostty && -z "${TERMINFO_MUX_KIND:-}" ]] &&
       jq -e 'type == "array" and . == ["modes.color-scheme-reporting"]' <<<"${selected_ids-null}" >/dev/null; then
      ghostty_theme_setting=$(jq -er '.setting' <<<"$TERMINFO_GHOSTTY_THEME_DECLARATION")
      ghostty_theme_value=$(jq -er '.value' <<<"$TERMINFO_GHOSTTY_THEME_DECLARATION")
      ghostty_theme_arg="--${ghostty_theme_setting}=${ghostty_theme_value}"
      target_launch_args+=("$ghostty_theme_arg")
      target_render_pin="${target_render_pin:+${target_render_pin},}theme-light-dark"
      TERMINFO_NON_DEFAULT_SETTING=$(jq -c --arg ev "${ghostty_theme_arg#--}" '. + {launchEvidence: $ev}' \
        <<<"$TERMINFO_GHOSTTY_THEME_DECLARATION")
      export TERMINFO_NON_DEFAULT_SETTING
    fi
  fi

  # xterm's default paste (Shift+Insert) reads X11 PRIMARY, not CLIPBOARD (#32164, @cto a4ec8fe2), so an
  # xterm run also owns a PRIMARY baseline. The route is believed
  # only while nothing rebinds it: the launch must carry no translation or selectToClipboard resource, and
  # the display, environment and private HOME no resource database. Refused, never recorded and continued.
  primary_receipt=null
  if [[ "$target_id" == xterm ]]; then
    # Every argument xterm is launched with: its own and the clipboard profile's (33119's read-allowed -xrm).
    if rebinding=$(xterm_paste_rebinding_arg "${target_launch_args[@]}" "${target_clipboard_args[@]}"); then
      echo "xterm launch argument rebinds paste: $rebinding" >&2
      exit 2
    fi
    resource_manager=$(xprop -root RESOURCE_MANAGER 2>&1)
    [[ "$resource_manager" == "RESOURCE_MANAGER:  not found." ]] || {
      echo "Owned display carries a resource database: $resource_manager" >&2
      exit 2
    }
    for name in XENVIRONMENT XAPPLRESDIR XUSERFILESEARCHPATH XFILESEARCHPATH; do
      [[ -z "${!name:-}" ]] || { echo "xterm resource search variable is set: $name" >&2; exit 2; }
    done
    for file in "$HOME/.Xdefaults" "$HOME/.Xresources" "$HOME/.Xdefaults-$(uname -n)"; do
      [[ ! -e "$file" ]] || { echo "Private HOME carries an X resource file: $file" >&2; exit 2; }
    done
  fi
  # Ghostty copies a line selection to PRIMARY. Only measure it on our private display (#34529).
  if [[ "$target_id" == xterm || ( "$target_id" == ghostty && "$target_version" == 1.4.0 &&
        "$TERMINFO_CLIPBOARD_PROFILE" == default && -z "${TERMINFO_MUX_KIND:-}" &&
        ( "$selected_ids" == null || "$selected_ids" =~ \"extensions\.osc133-[abcp]\" ) ) ]]; then
    primary_path="$HOME/primary-baseline.txt"
    printf 'terminfo-owned-primary-%s' "$TERMINFO_RUN_ID" > "$primary_path"
    chmod 600 "$primary_path"
    primary_sha=$(sha256sum "$primary_path" | cut -d ' ' -f 1)
    xclip -quiet -selection primary -in "$primary_path" </dev/null >/out/xclip-primary-owner.log 2>&1 &
    primary_helper_pid=$!
    for _ in $(seq 1 100); do
      kill -0 "$primary_helper_pid" 2>/dev/null || { cat /out/xclip-primary-owner.log >&2; exit 2; }
      if timeout 1 xclip -selection primary -out > "$HOME/primary-initial-read.txt" 2>/out/xclip-primary-read.err &&
         cmp -s "$primary_path" "$HOME/primary-initial-read.txt"; then
        break
      fi
      sleep 0.1
    done
    [[ -r "$HOME/primary-initial-read.txt" &&
       "$(sha256sum "$HOME/primary-initial-read.txt" | cut -d ' ' -f 1)" == "$primary_sha" ]] || {
      echo "Owned xclip PRIMARY baseline did not survive independent selection read" >&2
      cat /out/xclip-primary-owner.log /out/xclip-primary-read.err >&2
      exit 2
    }
    primary_receipt=$(jq -n --argjson helperPid "$primary_helper_pid" --arg baselinePath "$primary_path" \
      --arg baselineSha "$primary_sha" \
      --arg initialSha "$(sha256sum "$HOME/primary-initial-read.txt" | cut -d ' ' -f 1)" \
      '{helperPid:$helperPid,baselinePath:$baselinePath,baselineSha256:$baselineSha,initialReadSha256:$initialSha}')
  fi

  export TERMINFO_CAPTURE_DIRECTORY=/out/artifacts
  export TERMINFO_RUNTIME_PROVENANCE=/out/runtime-provenance.json
  export TERMINFO_CLIPBOARD_FIXTURE_RECEIPT=/out/clipboard-fixture.json
  collector_command=(bun --no-env-file "$TERMINFO_RUNNER" test --serve)
  if [[ -n "${TERMINFO_MUX_KIND:-}" ]]; then
    validate_mux_outer "$target_id" "$TERMINFO_MUX_KIND" || exit 2
    case "$TERMINFO_MUX_KIND" in tmux|screen|herdr|zellij) ;; *) echo "Unknown owned multiplexer: $TERMINFO_MUX_KIND" >&2; exit 2 ;; esac
    export TERMINFO_OUTER_COLOUR_RECORD=/out/outer-colour-record.json
    collector_command=(bash "$runner_dir/linux-container-run.sh" --mux-shell /out)
  fi
  # #37249 (@cto f584ccea condition 2): the Linux Ghostty viewport route presses Ghostty 1.4.0's DEFAULT
  # bindings, so the run records every config file Ghostty loads at launch and refuses one that could rebind
  # them. Ghostty 1.4.0 reads $XDG_CONFIG_HOME/ghostty/config, then config.ghostty (src/config/Config.zig
  # loadDefaultFiles; XDG_CONFIG_HOME defaults to $HOME/.config). The private HOME is a fresh tmpfs, so both are
  # normally absent. A keybind or config-file line, in a file or in the launch arguments, refuses the launch.
  record_ghostty_config() {
    local dir="${XDG_CONFIG_HOME:-$HOME/.config}/ghostty" file arg
    : > /out/ghostty-config.txt
    for file in "$dir/config" "$dir/config.ghostty"; do
      if [[ -e "$file" ]]; then
        printf 'present\t%s\t%s\n' "$file" "$(sha256sum "$file" | cut -d ' ' -f 1)" >> /out/ghostty-config.txt
        if grep -Eq '^[[:space:]]*(keybind|config-file)[[:space:]]*=' "$file"; then
          echo "Ghostty config $file binds keys or includes another file; the default-binding viewport route cannot hold" >&2
          return 1
        fi
      else
        printf 'absent\t%s\n' "$file" >> /out/ghostty-config.txt
      fi
    done
    for arg in "$@"; do
      if [[ "$arg" == --keybind* || "$arg" == --config-file* ]]; then
        echo "Ghostty launch argument $arg rebinds keys or loads another config; the default-binding viewport route cannot hold" >&2
        return 1
      fi
    done
    printf 'keybind\tnone\n' >> /out/ghostty-config.txt
  }
  if [[ "$target_id" == ghostty ]]; then
    record_ghostty_config "${target_launch_args[@]}" "${target_clipboard_args[@]}" || exit 2
  fi
  # The declared invocation: what the descriptor table launches, exactly and uniformly.
  printf -v target_config '%q ' nice -n 10 "$target_binary" "${target_launch_args[@]}" \
    "${target_clipboard_args[@]}" "${target_command_lead[@]}" "${collector_command[@]}"
  if [[ "$target_id" == wezterm ]]; then
    printf '%s\n' "$target_config" > /out/target-config.txt
    # A missing measurement invalidates the report rows through their existing reader,
    # rather than introducing another run-level launch refusal.
    if ! sha256sum "${target_binary%/*}/wezterm-gui" > /out/owner-executable.sha256 2> /out/owner-executable.stderr; then
      echo "WezTerm prelaunch owner digest unavailable; report rows remain invalid" >&2
    fi
  fi
  unset TERM_FEATURES OSC7577_TOKEN
  export TERMINFO_TERM_FEATURES_LAUNCH="$TERMINFO_RUN_ID"
  link_recorder_dir=
  if needs_direct_link_recorder "$target_id" "${TERMINFO_MUX_KIND:-}" "$selected_ids"; then
    setup_link_recorder /out || exit 2
    link_recorder_dir=/out/link-recorder
  fi
  PATH="${link_recorder_dir:+$link_recorder_dir:}$PATH" nice -n 10 "$target_binary" "${target_launch_args[@]}" "${target_clipboard_args[@]}" "${target_command_lead[@]}" \
    "${collector_command[@]}" >/out/daemon.log 2>&1 &
  daemon_pid=$!
  daemon_dir="$HOME/.terminfo-dev/daemons"
  daemon_file=$(await_owned_daemon "$daemon_dir" "$daemon_pid") || { cat /out/daemon.log >&2; exit 2; }
  jq 'del(.token)' "$daemon_file" > /out/daemon-registration.json || {
    registration_copy_status=$?
    echo "$daemon_file: Owned preflight collector registration copy failed (jq exit $registration_copy_status); expected the live owned collector JSON returned by readiness" >&2
    exit 2
  }
  port=$(jq -er .port /out/daemon-registration.json)
  token=$(jq -er .token "$daemon_file")
  curl --fail-with-body --silent --show-error "http://127.0.0.1:$port/info" > /out/info.json
  jq -e --arg run "$TERMINFO_RUN_ID" '.runId == $run' /out/info.json >/dev/null || {
    echo "Daemon info has wrong run ID" >&2; exit 2;
  }
  jq -n --arg write "$(printf '\033[c')" --arg read '\x1b\[\?[0-9;]*c' \
    '{commands:[{write:$write,read:$read,timeout:2000}]}' >"$HOME/query.json"
  curl --fail-with-body --silent --show-error -H "Authorization: Bearer $token" \
    -H 'Content-Type: application/json' --data-binary @"$HOME/query.json" \
    "http://127.0.0.1:$port/query" > /out/da1-observation.json
  jq -e '.results[0].response | type == "string" and length > 0' /out/da1-observation.json >/dev/null || {
    echo "DA1 query did not return a reply; run invalid" >&2; exit 2;
  }
  jq -n --arg write "$(printf '\033[>q')" --arg read '\x1bP>\|[^\x1b]*\x1b\\' \
    '{commands:[{write:$write,read:$read,timeout:2000}]}' >"$HOME/version-query.json"
  curl --fail-with-body --silent --show-error -H "Authorization: Bearer $token" \
    -H 'Content-Type: application/json' --data-binary @"$HOME/version-query.json" \
    "http://127.0.0.1:$port/query" > /out/xtversion-observation.json
  case "$target_xtversion_mode" in
    require)
      jq -e --arg expect "$target_xtversion_expect" \
        '.results[0].response | type == "string" and contains($expect)' \
        /out/xtversion-observation.json >/dev/null || {
        echo "XTVERSION did not return the measured $target_id answer $target_xtversion_expect; run invalid" >&2
        exit 2
      }
      ;;
    record)
      # The answer (or its absence) is written down and named; this target is not yet measured through
      # the apparatus, so the raw reply is evidence, not a silent skip. (27874 launcher-target-family)
      echo "$target_id: XTVERSION not yet measured; recorded reply $(jq -c '.results[0].response // null' /out/xtversion-observation.json)" >&2
      ;;
    *) echo "No XTVERSION expectation declared for $target_id" >&2; exit 2 ;;
  esac
  timeout 10 xdotool search --sync --onlyvisible --pid "$daemon_pid" > /out/windows.txt
  [[ "$(wc -l < /out/windows.txt)" == 1 ]] || { echo "Ambiguous owned probe window" >&2; exit 2; }
  read -r window_id </out/windows.txt
  [[ "$(xdotool getwindowpid "$window_id")" == "$daemon_pid" ]] || {
    echo "Probe window does not belong to the launched $target_id" >&2; exit 2;
  }
  collector_pid=$(jq -er .pid /out/daemon-registration.json)
  [[ "$collector_pid" =~ ^[0-9]+$ && -r "/proc/$collector_pid/status" ]] || {
    echo "Collector daemon registration does not identify a live process" >&2; exit 2;
  }
  window_pid=$(xdotool getwindowpid "$window_id")
  live_executable=$(readlink -f "/proc/$daemon_pid/exe")
  [[ -f "$live_executable" && -x "$live_executable" ]] || {
    echo "Owned $target_id PID has no live executable" >&2; exit 2;
  }
  live_executable_sha=$(sha256sum "/proc/$daemon_pid/exe" | cut -d ' ' -f 1)
  printf '%s  %s\n' "$live_executable_sha" "$live_executable" > /out/live-executable.sha256
  fixture_target='{"kind":"app"}'
  if [[ -n "${TERMINFO_MUX_KIND:-}" ]]; then
    # No capture-authority receipt has been issued to this preflight collector.
    process_identity "$collector_pid" | jq --arg run "$TERMINFO_RUN_ID" \
      '{pid,startTicks,launchRunId:$run}' > /out/preflight-identity.json
    preflight_pid=$collector_pid
    read -r outer_shell_pid < /out/outer-shell.pid
    kill "$preflight_pid"
    mux_socket_receipt=
    [[ "$TERMINFO_MUX_KIND" != tmux ]] || mux_socket_receipt=/out/mux-socket.txt
    daemon_file=$(await_owned_daemon "$daemon_dir" "$daemon_pid" "$preflight_pid" "$mux_socket_receipt") || {
      cat /out/daemon.log >&2; exit 2;
    }
    jq 'del(.token)' "$daemon_file" > /out/mux-daemon-registration.json || {
      registration_copy_status=$?
      echo "$daemon_file: Owned mux collector registration copy failed (jq exit $registration_copy_status); expected a new live owned collector JSON after preflight PID $preflight_pid retired" >&2
      exit 2
    }
    collector_pid=$(jq -er .pid /out/mux-daemon-registration.json)
    port=$(jq -er .port /out/mux-daemon-registration.json)
    token=$(jq -er .token "$daemon_file")
    curl --fail-with-body --silent --show-error "http://127.0.0.1:$port/info" > /out/mux-info.json
    jq -e --arg run "$TERMINFO_RUN_ID" --argjson pid "$collector_pid" \
      '.runId == $run and .pid == $pid' /out/mux-info.json >/dev/null || {
      echo "Inner collector info differs from its launch registration" >&2; exit 2;
    }
    mux_executable=$(readlink -f "$(command -v "$TERMINFO_MUX_KIND")")
    mux_session="terminfo-$TERMINFO_RUN_ID"
    case "$TERMINFO_MUX_KIND" in
      tmux)
        read -r mux_socket < /out/mux-socket.txt
        "$mux_executable" -V > /out/mux-version.txt
        mux_version=
        if [[ $(< /out/mux-version.txt) =~ ^tmux\ ([0-9]+\.[0-9]+[a-z]?)$ ]]; then
          mux_version=${BASH_REMATCH[1]}
        fi
        ;;
      screen)
        mux_sockets=("$HOME/.screen/"*."$mux_session")
        [[ "${#mux_sockets[@]}" == 1 && -S "${mux_sockets[0]}" ]] || {
          echo "Expected one owned Screen socket" >&2; exit 2;
        }
        mux_socket=${mux_sockets[0]}
        "$mux_executable" --version > /out/mux-version.txt
        mux_version=
        if [[ $(< /out/mux-version.txt) =~ ^Screen\ version\ ([0-9]+\.[0-9]+\.[0-9]+).* ]]; then
          mux_version=${BASH_REMATCH[1]}
        fi
        ;;
      herdr)
        read -r mux_socket < /out/mux-socket.txt
        "$mux_executable" --version > /out/mux-version.txt
        mux_version=
        if [[ $(< /out/mux-version.txt) =~ ^herdr\ ([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
          mux_version=${BASH_REMATCH[1]}
        fi
        ;;
      zellij)
        read -r mux_socket < /out/mux-socket.txt
        "$mux_executable" --version > /out/mux-version.txt
        mux_version=
        if [[ $(< /out/mux-version.txt) =~ ^zellij\ ([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
          mux_version=${BASH_REMATCH[1]}
        fi
        ;;
    esac
    [[ -n "$mux_version" ]] || { echo "Owned mux executable did not report its version" >&2; exit 2; }
    fixture_target=$(mux_receipt_target /out/preflight-identity.json "$outer_shell_pid" "$daemon_pid" "$collector_pid" \
      "$TERMINFO_MUX_KIND" "$mux_executable" "$mux_version" /out/mux-empty.conf "$mux_socket" "$mux_session")
  fi
  jq -n --arg run "$TERMINFO_RUN_ID" --arg profile "$TERMINFO_CLIPBOARD_PROFILE" \
    --arg display "$DISPLAY" --argjson number "$display_number" \
    --arg displayFdPath "$HOME/display-number" --argjson xvfbPid "$xvfb_pid" \
    --argjson terminalPid "$daemon_pid" --argjson collectorPid "$collector_pid" \
    --arg windowId "$window_id" --argjson windowPid "$window_pid" \
    --argjson helperPid "$helper_pid" --arg helperPath "$xclip_binary" --arg helperSha "$xclip_sha" \
    --arg baselinePath "$baseline_path" --arg baselineSha "$baseline_sha" --arg initialSha "$initial_read_sha" \
    --argjson primary "$primary_receipt" \
    --arg config "$target_config" --arg permissions "$clipboard_permissions" --argjson target "$fixture_target" \
    '{schemaVersion:1,runId:$run,profile:$profile,target:$target,
      display:{name:$display,number:$number,displayFdPath:$displayFdPath,xvfbPid:$xvfbPid},
      terminal:{pid:$terminalPid,collectorPid:$collectorPid,windowId:$windowId,windowPid:$windowPid},
      selection:{helperPid:$helperPid,helperExecutable:{path:$helperPath,sha256:$helperSha},
        baselinePath:$baselinePath,baselineSha256:$baselineSha,initialReadSha256:$initialSha}
        + (if $primary == null then {} else {primary:$primary} end),
      config:$config,permissions:$permissions}' > "$TERMINFO_CLIPBOARD_FIXTURE_RECEIPT"
  chmod 600 "$TERMINFO_CLIPBOARD_FIXTURE_RECEIPT"
  clipboard_fixture_sha=$(sha256sum "$TERMINFO_CLIPBOARD_FIXTURE_RECEIPT" | cut -d ' ' -f 1)
  xdotool getwindowgeometry --shell "$window_id" > /out/geometry.txt
  read -r source_sha source_path < /out/source-archive.sha256
  jq -n --slurpfile host /out/host-measured.json \
    --arg path "$live_executable" --arg sha "$live_executable_sha" \
    --arg version "$executable_version" --arg sourceSha "$source_sha" \
    --arg config "$target_config" \
    --rawfile font /out/font.txt --rawfile geometry /out/geometry.txt \
    --rawfile display /out/xdpyinfo.txt --rawfile gl /out/glxinfo.txt '
    $host[0] as $h | {
      executable:{path:$path,sha256:$sha,version:$version},
      sourceArtifact:({url:$h.sourceArtifact.url,sha256:$sourceSha}
        + (if ($h.sourceArtifact.kind // null) == "derived-source-tree"
           then {kind:$h.sourceArtifact.kind,narSri:$h.sourceArtifact.narSri,revision:$h.sourceArtifact.revision}
           else {} end)),
      runtime:{imageId:$h.runtime.imageId,imageTarSha256:$h.runtime.imageTarSha256,
        arch:$h.runtime.arch,nixLockRevision:$h.runtime.nixLockRevision,
        sourceRevision:$h.runtime.sourceRevision,cleanTree:($h.runtime.sourceTreeStatus == "clean"),
        suiteHash:$h.runtime.suiteHash},
      fixture:{definition:"Shared ProbeDefinition callbacks; capture checkpoints retained in each raw trace",
        config:$config,font:$font,geometry:$geometry,display:$display,gl:$gl}
    }' > "$TERMINFO_RUNTIME_PROVENANCE"
  if [[ -n "${TERMINFO_MUX_KIND:-}" ]]; then
    jq -n --slurpfile provenance "$TERMINFO_RUNTIME_PROVENANCE" --slurpfile info /out/info.json \
      --slurpfile da1 /out/da1-observation.json --slurpfile xtversion /out/xtversion-observation.json \
      --slurpfile preflight /out/preflight-identity.json --arg app "$target_id" --arg appVersion "$target_version" \
      --arg mux "$TERMINFO_MUX_KIND" --arg muxVersion "$mux_version" \
      --arg muxConfig "$(mux_profile_config "$TERMINFO_MUX_KIND" "${TERMINFO_MUX_PROFILE:-default}")" \
      --arg profile "$TERMINFO_CLIPBOARD_PROFILE" --arg permissions "$clipboard_permissions" '
      (if $profile == "default" then null else $permissions end) as $permissions |
      {subject:{kind:"mux",id:$mux,version:$muxVersion,os:$info[0].os,osVersion:$info[0].osVersion,
        outerTerminal:$app,mux:$mux,config:$muxConfig,permissions:$permissions},
       outerApp:{subject:{kind:"term",id:$app,version:$appVersion,os:$info[0].os,osVersion:$info[0].osVersion,
         outerTerminal:null,mux:null,config:$provenance[0].fixture.config,permissions:$permissions},
         rawReplies:{"device.primary-da":$da1[0].results[0].response,"collector.xtversion":$xtversion[0].results[0].response,
           "collector.preflightIdentity":($preflight[0]|tojson)},provenance:$provenance[0]}}' \
      > "$TERMINFO_RUNTIME_PROVENANCE.partial"
    mv "$TERMINFO_RUNTIME_PROVENANCE.partial" "$TERMINFO_RUNTIME_PROVENANCE"
  fi
  cat "/proc/$daemon_pid/stat" > /out/target-process-stat.txt
  date -u +%FT%TZ > /out/batch-wall-start.txt
  batch_status=0
  curl --fail-with-body --silent --show-error --max-time "$PROBE_BATCH_TIMEOUT_SECONDS" --output /out/v3-capture.json \
    --write-out '%{time_total}\n' \
    -H "Authorization: Bearer $token" "http://127.0.0.1:$port/probe" > /out/batch-elapsed-seconds.txt || batch_status=$?
  date -u +%FT%TZ > /out/batch-wall-end.txt
  [[ "$batch_status" == 0 ]] || { probe_batch_failure "$batch_status" >&2; exit "$batch_status"; }
  strip_capture_keepalive_prefix /out/v3-capture.json
  if [[ "$selected_ids" != null ]]; then
    jq -e --argjson ids "$selected_ids" '
      (.rawReplies["collector.selection"] | fromjson | .ids | sort) == ($ids | sort)' /out/v3-capture.json >/dev/null || {
      echo "Actual native selection differs from requested IDs; original capture retained" >&2
      exit 2
    }
  fi
  jq -e --slurpfile build "$build_receipt" '
    .schemaVersion == 4 and (.runId | type == "string" and test("^[0-9a-f]{32}$")) and
    .identity == "unverified" and .origin.kind == "collector" and
    .probeHash == $build[0].probeHash and .suiteId == $build[0].probeHash and
    .sourceRevision == $build[0].collectorRevision and
    (.rawReplies | type == "object") and (.assertions | type == "array") and
    (.results | type == "array") and (has("observations") | not)' /out/v3-capture.json >/dev/null || {
    echo "Daemon returned an invalid schema-4 capture: schema, identity, origin, suite, source or collection fields disagree; raw response retained" >&2
    exit 2
  }
  jq -e --arg executablePath "$live_executable" --arg executableSha "$live_executable_sha" \
    --arg target "$target_id" --arg mux "${TERMINFO_MUX_KIND:-}" '
    if $mux == "" then .subject.kind == "term" and .subject.id == $target and
       .provenance.executable.path == $executablePath and .provenance.executable.sha256 == $executableSha
     else .subject.kind == "mux" and .subject.id == $mux and .outerApp.subject.id == $target and
       .outerApp.provenance.executable.path == $executablePath and .outerApp.provenance.executable.sha256 == $executableSha end' \
    /out/v3-capture.json >/dev/null || {
    echo "Daemon named a target other than $target_id or a different executable ($(jq -c '.subject // null' /out/v3-capture.json)); raw response retained" >&2
    exit 2
  }
  probe_run_id=$(jq -er .runId /out/v3-capture.json)
  probe_run_sha=$(sha256sum /out/v3-capture.json | cut -d ' ' -f 1)

  # The shared callbacks captured this daemon's own window during collection of the
  # run. Keep the original owned geometry in its receipt; a later window search
  # or geometry sample cannot replace the measurement recorded in provenance.
  #
  # A frame exists only when a selected probe called ctx.capture. A selection of pure queries
  # carries none, and that is a fact about the run, not a failure of it (27875): record
  # "no frame captured" and carry the run, instead of refusing it on a bare `jq -er` exit 2 that
  # named nothing. A probe that wanted a frame still fails by name in its own result, so the run's
  # results list exactly the frame-needing ids that were selected.
  capture_frame=$(jq -c '[.results[].frames[]? | select(.role == "target")][0] // null' /out/v3-capture.json)
  if [[ "$capture_frame" == null ]]; then
    echo "no frame captured: no selected probe called ctx.capture" >&2
    capture_receipt=null
  else
    # The frame is checked against the source its capture route wrote, never assumed to be an xwd
    # (33334): the shared window grab keeps an xwd source, the OSC 22 pointer-composited capture a
    # png one, and a selection of only extensions.osc22-pointer has no xwd-sourced frame at all.
    png_sha=$(jq -er '.ref | select(test("^sha256:[a-f0-9]{64}$")) | sub("^sha256:"; "")' <<<"$capture_frame")
    source_sha=$(jq -er '.sourceRef | select(test("^sha256:[a-f0-9]{64}$")) | sub("^sha256:"; "")' <<<"$capture_frame")
    # 34127: a capture now retains its X window dump zstd-compressed as <sha>.xwd.zst, the sha naming
    # the stored bytes like every other retained file, so the digest check below is unchanged. A raw
    # <sha>.xwd from an earlier capture still reads; both keep the xwd receipt shape.
    if [[ -r "/out/artifacts/$source_sha.xwd.zst" ]]; then source_kind=xwd source_extension=xwd.zst
    elif [[ -r "/out/artifacts/$source_sha.xwd" ]]; then source_kind=xwd source_extension=xwd
    elif [[ -r "/out/artifacts/$source_sha.png" ]]; then source_kind=png source_extension=png
    else source_kind="" source_extension=""; fi
    [[ -r "/out/artifacts/$png_sha.png" && -n "$source_kind" ]] || {
      echo "Callback capture artifacts are missing: frame artifacts/$png_sha.png, source artifacts/$source_sha.xwd.zst, .xwd or .png" >&2
      exit 2
    }
    source_file="artifacts/$source_sha.$source_extension"
    [[ "$(sha256sum "/out/artifacts/$png_sha.png" | cut -d ' ' -f 1)" == "$png_sha" &&
       "$(sha256sum "/out/$source_file" | cut -d ' ' -f 1)" == "$source_sha" ]] || {
      echo "Callback capture digest mismatch" >&2; exit 2;
    }
    magick identify "/out/artifacts/$png_sha.png" > /out/image-info.txt
    capture_receipt=$(jq -n --arg kind "$source_kind" --arg source "$source_file" --arg sourceSha "$source_sha" \
      --arg png "artifacts/$png_sha.png" --arg pngSha "$png_sha" \
      '(if $kind == "xwd" then {xwd:$source,xwdSha256:$sourceSha} else {sourcePng:$source,sourcePngSha256:$sourceSha} end)
        + {png:$png,pngSha256:$pngSha}')
  fi
  if compgen -G "/out/artifacts/*" >/dev/null; then
    sha256sum /out/artifacts/* > /out/capture-hashes.txt
  else
    : > /out/capture-hashes.txt
  fi
  # The decode context is a MEASURED fact, never the pin's promise (28752): the probe run records it
  # beside the other collector facts, and it is copied into the run's context here. A selection that
  # ran no plain-written row measured nothing, and a terminal that answered no cursor report is
  # silent: each state is named, rather than implying a decoding; a value that is present and
  # unparsable aborts the run instead of silently reporting the default.
  decoding=$(jq -r '(.rawReplies["collector.utf8Decoding"] // "{}") | fromjson |
    if has("decoding") then (.decoding // "silent") else "not-measured" end' /out/v3-capture.json)
  jq -n --arg run "$TERMINFO_RUN_ID" --arg probe "$probe_run_id" --argjson capture "$capture_receipt" \
    --arg decoding "$decoding" \
    --arg render "${target_render_pin:-terminal-default}" \
    '{status:"raw-unreviewed-history",runId:$run,probeRunId:$probe,capture:$capture,context:"linux-x86_64-xvfb-llvmpipe",locale:"C.UTF-8",decoding:$decoding,render:$render}' \
    > /out/observed.json
  read -r invocation_sha invocation_path < /out/invocation.sha256
  read -r source_sha source_path < /out/source-archive.sha256
  kitty_bytes_receipt=null
  if [[ -n "${TERMINFO_KITTY_DUMP_BYTES:-}" && -f "$TERMINFO_KITTY_DUMP_BYTES" ]]; then
    chmod 600 "$TERMINFO_KITTY_DUMP_BYTES"
    kitty_bytes_len=$(wc -c < "$TERMINFO_KITTY_DUMP_BYTES" | tr -d '[:space:]')
    kitty_bytes_sha=$(sha256sum "$TERMINFO_KITTY_DUMP_BYTES" | cut -d ' ' -f 1)
    kitty_bytes_receipt=$(jq -n --arg path "kitty-bytes.bin" --argjson bytes "$kitty_bytes_len" --arg sha "$kitty_bytes_sha" \
      '{path:$path,bytes:$bytes,sha256:$sha}')
  fi
  jq -n --argjson ids "$selected_ids" --arg run "$TERMINFO_RUN_ID" \
    --arg executablePath "$live_executable" --arg executableSha "$live_executable_sha" \
    --arg invocationPath "$invocation_path" --arg invocationSha "$invocation_sha" \
    --arg executableVersion "$executable_version" \
    --arg sourcePath "$source_path" --arg sourceSha "$source_sha" \
    --arg runnerSha "$runner_sha" --arg receiptSha "$receipt_sha" \
    --arg probeRun "$probe_run_id" --arg probeSha "$probe_run_sha" --argjson capture "$capture_receipt" \
    --argjson kittyBytes "$kitty_bytes_receipt" \
    --arg profile "$TERMINFO_CLIPBOARD_PROFILE" --arg clipboardSha "$clipboard_fixture_sha" \
    --arg sessionBusSha "$(sha256sum /out/session-bus.json | cut -d ' ' -f 1)" \
    --rawfile glxinfo /out/glxinfo.txt --rawfile xdpyinfo /out/xdpyinfo.txt \
    --rawfile font /out/font.txt --rawfile geometry /out/geometry.txt \
    --argjson focusHelperPid "$focus_helper_pid" --arg focusHelperWindow "$focus_helper_window" \
    --arg focusHelperGeometry "$focus_helper_geometry" \
    '{runId:$run,
      executable:{path:$executablePath,version:$executableVersion,sha256:$executableSha},
      invocation:{path:$invocationPath,sha256:$invocationSha},
      sourceArtifact:{path:$sourcePath,sha256:$sourceSha},
      collector:{frozenRunnerSha256:$runnerSha,buildReceiptSha256:$receiptSha},
      probeRun:{path:"v3-capture.json",runId:$probeRun,sha256:$probeSha},
      display:{glxinfo:$glxinfo,xdpyinfo:$xdpyinfo,font:$font,geometry:$geometry,
        focusHelper:{pid:$focusHelperPid,window:$focusHelperWindow,geometry:$focusHelperGeometry}},
      clipboardFixture:{path:"clipboard-fixture.json",runId:$run,profile:$profile,sha256:$clipboardSha},
      sessionBus:{path:"session-bus.json",sha256:$sessionBusSha},
      capture:$capture}
      + (if $ids == null then {} else {selectedIDs:$ids} end)
      + (if $kittyBytes == null then {} else {kittyBytes:$kittyBytes} end)' \
    > /out/container-receipt.json
  if [[ "$target_id" == xterm && "$target_preset" == trace ]]; then
    kill "$daemon_pid" 2>/dev/null || true
    wait "$daemon_pid" 2>/dev/null || true
    [[ -s "$HOME/Trace-parent.out" ]] || {
      echo "xterm trace control run produced no Trace-parent.out" >&2
      exit 2
    }
    install -m 0600 "$HOME/Trace-parent.out" /out/Trace-parent.out
  fi
  exit 0
fi

usage() {
  echo "Usage: $0 --target kitty|xterm|ghostty|wezterm|alacritty [--preset baseline|current|default|trace] --clipboard-profile default|allow|deny-read [--mux tmux|screen|herdr|zellij] [--mux-profile default|truecolor|altscreen-truecolor|set-titles] [--ids ID,ID] OUTPUT_DIRECTORY" >&2
  echo "A source-tree collector also needs TERMINFO_PROBE_HASH and TERMINFO_SOURCE_REVISION" >&2
  echo "  from sourceSuiteEnvironment() in packages/admin/versions.ts, or serve.ts refuses the run." >&2
  echo "Retains raw/v3-capture.json, then finalizes a private sibling." >&2
  echo "That sibling and its completion receipt retain private collection custody." >&2
  echo "This launcher has no capture-only mode; do not use it for a raw-only authorization." >&2
  exit 2
}
target_id=
preset=default
clipboard_profile=
probe_ids=null
mux_kind=
mux_profile=default
output_parent=
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --mux)
      [[ "$#" -ge 2 && -z "$mux_kind" ]] || usage
      mux_kind=$2
      case "$mux_kind" in tmux|screen|herdr|zellij) ;; *) echo "Unknown multiplexer: $mux_kind" >&2; exit 2 ;; esac
      shift 2
      ;;
    --mux-profile)
      [[ "$#" -ge 2 && -n "${2:-}" && "${2:-}" != --* ]] || usage
      mux_profile=$2
      shift 2
      ;;
    --target)
      [[ "$#" -ge 2 && -n "${2:-}" && "${2:-}" != --* ]] || usage
      target_id=$2
      shift 2
      ;;
    --preset)
      [[ "$#" -ge 2 && -n "${2:-}" && "${2:-}" != --* ]] || usage
      preset=$2
      shift 2
      ;;
    --clipboard-profile)
      [[ "$#" -ge 2 && -n "${2:-}" && "${2:-}" != --* ]] || usage
      clipboard_profile=$2
      shift 2
      ;;
    --ids)
      [[ "$#" -ge 3 && "${2:-}" != --* ]] || { echo "Missing --ids value" >&2; usage; }
      [[ "$probe_ids" == null ]] || { echo "Repeated --ids" >&2; usage; }
      probe_ids=$(jq -cen --arg list "$2" '$list | split(",") | if length > 0 and all(.[]; test("^[a-z0-9][a-z0-9.-]*$")) and (unique | length) == length then . else error("Invalid probe IDs") end') || { echo "Invalid probe IDs" >&2; exit 2; }
      shift 2
      ;;
    -*)
      echo "Unknown flag or unexpected launch argument: $1" >&2
      usage
      ;;
    *)
      [[ -z "$output_parent" ]] || { echo "Unknown flag or unexpected launch argument: $1" >&2; usage; }
      output_parent=$1
      shift
      ;;
  esac
done
[[ -n "$target_id" && -n "$clipboard_profile" && -n "$output_parent" ]] || usage
validate_mux_outer "$target_id" "$mux_kind" || exit 2
mux_profile_config "$mux_kind" "$mux_profile" >/dev/null || exit 2
case "$target_id" in
  kitty|xterm|ghostty|wezterm|alacritty) ;;
  *) echo "Unknown target: $target_id" >&2; exit 2 ;;
esac
case "$clipboard_profile" in
  default|allow|deny-read) ;;
  *) echo "Unknown clipboard profile: $clipboard_profile" >&2; exit 2 ;;
esac
if [[ "$target_id" == kitty ]]; then
  case "$preset" in
    baseline|current) ;;
    *) echo "Kitty takes --preset baseline|current" >&2; exit 2 ;;
  esac
elif [[ "$target_id" == xterm && -z "$mux_kind" ]]; then
  case "$preset" in
    default|trace) ;;
    *) echo "xterm takes --preset default|trace" >&2; exit 2 ;;
  esac
elif [[ "$preset" != default ]]; then
  echo "$target_id has only the default preset" >&2
  exit 2
fi
script_dir=$(cd "$(dirname "$0")" && pwd -P)
vendor_root=$(cd "$script_dir/.." && pwd -P)
# Terminfo builds from its own checkout (#41606): the image flake, its lock and bun.lock sit at this root, so the
# run records this checkout's pins and never a superproject's.
code_root=$vendor_root
[[ -f "$code_root/flake.nix" && -f "$code_root/flake.lock" && -f "$code_root/bun.lock" ]] || {
  echo "Expected the Terminfo checkout root $code_root to hold flake.nix, flake.lock and bun.lock" >&2; exit 2;
}
mkdir -p "$output_parent"
output_parent=$(cd "$output_parent" && pwd -P)
# One identity per run (#34269): the host composer hands its draft id down as
# TERMINFO_CAPTURE_RUN_ID and the collector draft, the owner assertion and this launcher must all
# name it. Minting a second, unrelated id here made /probe refuse every Linux pass with
# "Capture identity X differs from this daemon's launch run Y". Mint only when nobody stated one.
resolve_run_id() {
  local handed="${TERMINFO_CAPTURE_RUN_ID:-}"
  if [[ -z "$handed" ]]; then
    od -An -tx1 -N16 /dev/urandom | tr -d ' \n'
    return
  fi
  [[ "$handed" =~ ^[0-9a-f]{32}$ ]] || {
    echo "TERMINFO_CAPTURE_RUN_ID must be the 32-lowercase-hex run identity the host handed down, got '$handed'" >&2
    return 2
  }
  printf '%s' "$handed"
}
run_id=$(resolve_run_id) || exit 2
run_dir="$output_parent/$run_id"
mkdir "$run_dir"
mkdir -p "$run_dir/prep/receipt" "$run_dir/raw"
prep="$run_dir/prep"
raw="$run_dir/raw"

# Resolve the declared workspace, then freeze the single CLI producer's output
# with its public package imports into the content-addressed image input.
# Plain bun, not hh's `@in --`: that wrapper only resolves a checkout that carries tools/@in, which Terminfo does not.
(
  cd "$code_root" &&
  bun install --frozen-lockfile --ignore-scripts &&
  bun scripts/build-cli.ts &&
  mkdir -p "$prep/bundle" &&
  # playwright-core (an optional dependency of @termless/core) requires chromium-bidi only on its lazy BiDi-over-CDP
  # path and declares no dependency on it, so this checkout's install never links it there (#41606). Left external, a
  # run that ever reaches that path fails loudly on the missing module.
  bun build \
    packages/terminfo.dev/dist/terminfo.bundle.mjs \
    --external chromium-bidi --external 'chromium-bidi/*' \
    --target=bun --outdir "$prep/bundle" &&
  mv "$prep/bundle/terminfo.bundle.js" "$prep/bundle/index.js"
) > "$prep/bundle-build.log" 2>&1 || {
  cat "$prep/bundle-build.log" >&2
  echo "Offline frozen runner build failed; preserved at $run_dir" >&2
  exit 2
}
cli_bundle="$vendor_root/packages/terminfo.dev/dist/terminfo.bundle.mjs"
cli_receipt="$vendor_root/packages/terminfo.dev/dist/terminfo.bundle.receipt.json"
[[ -s "$cli_bundle" && -s "$cli_receipt" && -s "$prep/bundle/index.js" ]] || {
  echo "CLI producer or frozen runner output is missing; preserved at $run_dir" >&2; exit 2;
}
suite_hash=$(require_cli_producer_receipt "$cli_receipt" "$vendor_root/packages/terminfo.dev/bin/terminfo.mjs") || exit 2
source_revision=$(jq -er .collectorRevision "$cli_receipt")
cli_bundle_sha=$(sha256sum "$cli_bundle" | cut -d ' ' -f 1)
[[ "$cli_bundle_sha" == "$(jq -er .bundleSha256 "$cli_receipt")" &&
   "$source_revision" == "$(git -C "$vendor_root" rev-parse HEAD)" ]] || {
  echo "CLI bytes or source revision differ from producer receipt" >&2; exit 2;
}
cp "$cli_receipt" "$prep/bundle/terminfo.bundle.receipt.json"
frozen_runner_sha=$(sha256sum "$prep/bundle/index.js" | cut -d ' ' -f 1)
build_receipt_sha=$(sha256sum "$prep/bundle/terminfo.bundle.receipt.json" | cut -d ' ' -f 1)
cp "$script_dir/linux-container-run.sh" "$prep/bundle/linux-container-run.sh"
# The Notify recorder runs under the image's Bun beside the runner (#33053). It imports only node builtins, so its
# committed source is the frozen input; the bundle NAR and tar hashes in the host receipt cover its bytes.
notify_recorder_source="$vendor_root/packages/terminfo.dev/src/linux-notify-recorder.ts"
[[ -s "$notify_recorder_source" ]] || {
  echo "Notify recorder source is missing: $notify_recorder_source; preserved at $run_dir" >&2; exit 2;
}
cp "$notify_recorder_source" "$prep/bundle/linux-notify-recorder.ts"
# The subreaper helper the Zellij mux shell re-execs through (#38759); like the recorder, it imports only bun:ffi.
subreaper_source="$vendor_root/packages/terminfo.dev/src/linux-subreaper-exec.ts"
[[ -s "$subreaper_source" ]] || {
  echo "Subreaper helper source is missing: $subreaper_source; preserved at $run_dir" >&2; exit 2;
}
cp "$subreaper_source" "$prep/bundle/linux-subreaper-exec.ts"
(
  cd "$prep"
  tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -cf runner-bundle.tar -C bundle .
)
bundle_sha=$(nix hash path --type sha256 --sri "$prep/bundle")
bundle_tar_sha=$(sha256sum "$prep/runner-bundle.tar" | cut -d ' ' -f 1)
source_status=clean
[[ -z "$(git -C "$vendor_root" status --porcelain)" ]] || source_status=dirty
root_revision=$(git -C "$code_root" rev-parse HEAD)
nix_lock_revision=$(jq -er '.nodes.nixpkgs.locked.rev' "$code_root/flake.lock")
root_lock_sha=$(sha256sum "$code_root/bun.lock" | cut -d ' ' -f 1)
# The image build and the image name below read the same value, so both mean the same image.
export TERMINFO_LINUX_PORTAL=0
[[ "$probe_ids" != *'"modes.color-scheme-reporting"'* ]] || TERMINFO_LINUX_PORTAL=1
(
  cd "$code_root"
  TERMINFO_LINUX_RUNNER_DIR="$prep/bundle" TERMINFO_LINUX_RUNNER_SHA256="$bundle_sha" \
    nix build --impure ".#${target_id}-visual-${preset}-image" --out-link "$prep/image.tar" \
      --option max-jobs 2 --option cores 2 -L
) > "$prep/nix-build.log" 2>&1 || {
  tail -100 "$prep/nix-build.log" >&2
  echo "Nix image build failed; preserved at $run_dir" >&2
  exit 2
}
image_tar_sha=$(sha256sum "$prep/image.tar" | cut -d ' ' -f 1)
image_reference=$(
  cd "$code_root"
  TERMINFO_LINUX_RUNNER_DIR="$prep/bundle" TERMINFO_LINUX_RUNNER_SHA256="$bundle_sha" \
    nix eval --impure --raw ".#${target_id}-visual-${preset}-image" \
      --apply '(image: image.imageName + ":" + image.imageTag)'
)
docker load --input "$prep/image.tar" >"$prep/docker-load.txt"
release_image_root "$prep"
image_id=$(docker image inspect "$image_reference" --format '{{.Id}}')
docker image inspect "$image_id" > "$prep/image-inspect.json"
image_arch=$(docker image inspect "$image_id" --format '{{.Architecture}}')
[[ "$image_arch" == amd64 ]] || { echo "Loaded image architecture is $image_arch, expected amd64" >&2; exit 2; }
# The image's own labels are the identity: the launcher reads them and passes them on, so the
# declared target, version and source describe the bytes the image actually carries (@cto 1100603).
label_prefix="org.hallohuman.terminfo.${target_id}."
jq -e --arg label "${label_prefix}preset" --arg preset "$preset" \
  --arg versionLabel "${label_prefix}version" '
  .[0].Config.Labels[$label] == $preset and
  (.[0].Config.Labels[$versionLabel] | type == "string" and length > 0)' \
  "$prep/image-inspect.json" >/dev/null || {
  echo "Loaded image lacks declared $target_id preset metadata" >&2; exit 2;
}
target_version=$(jq -er --arg label "${label_prefix}version" '.[0].Config.Labels[$label]' "$prep/image-inspect.json")
source_url=$(jq -er --arg label "${label_prefix}source-url" '.[0].Config.Labels[$label] // ""' "$prep/image-inspect.json")
source_sri=$(jq -er --arg label "${label_prefix}source-sri" '.[0].Config.Labels[$label] // ""' "$prep/image-inspect.json")
# `source_revision` above is the COLLECTOR revision; the proof's upstream revision must not shadow it.
proof_kind=$(jq -er --arg label "${label_prefix}source-kind" '.[0].Config.Labels[$label] // ""' "$prep/image-inspect.json")
proof_nar_sri=$(jq -er --arg label "${label_prefix}source-nar-sri" '.[0].Config.Labels[$label] // ""' "$prep/image-inspect.json")
proof_revision=$(jq -er --arg label "${label_prefix}source-revision" '.[0].Config.Labels[$label] // ""' "$prep/image-inspect.json")
# Kitty's image predates the uniform TERMINFO_TARGET_* names; map its env either way, and check the
# image really declares what the labels and the receipt are about to claim.
case "$target_id" in
  kitty)
    binary_env=KITTY_BINARY
    version_env=KITTY_EXPECTED_VERSION
    url_env=KITTY_SOURCE_URL
    sri_env=KITTY_SOURCE_SRI
    archive_env=KITTY_SOURCE_ARCHIVE
    preset_env=TERMINFO_KITTY_PRESET
    ;;
  *)
    binary_env=TERMINFO_TARGET_BINARY
    version_env=TERMINFO_TARGET_VERSION
    url_env=TERMINFO_TARGET_SOURCE_URL
    sri_env=TERMINFO_TARGET_SOURCE_SRI
    archive_env=TERMINFO_TARGET_SOURCE_ARCHIVE
    preset_env=TERMINFO_TARGET_PRESET
    ;;
esac
for declared_env in "$preset_env=$preset" "$version_env=$target_version" \
  "$url_env=$source_url" "$sri_env=$source_sri"; do
  jq -e --arg entry "$declared_env" '.[0].Config.Env | index($entry) != null' \
    "$prep/image-inspect.json" >/dev/null || {
    echo "Loaded image environment disagrees with declared $target_id metadata: $declared_env" >&2
    exit 2
  }
done
# The uniform source-proof metadata is declared by every mkVisualImage target; kitty's own image
# predates it and its target never derives a tree, so its absence is not a disagreement.
if [[ "$target_id" != kitty ]]; then
  for declared_env in "TERMINFO_TARGET_SOURCE_KIND=$proof_kind" \
    "TERMINFO_TARGET_SOURCE_NAR_SRI=$proof_nar_sri" \
    "TERMINFO_TARGET_SOURCE_REVISION=$proof_revision"; do
    jq -e --arg entry "$declared_env" '.[0].Config.Env | index($entry) != null' \
      "$prep/image-inspect.json" >/dev/null || {
      echo "Loaded image environment disagrees with declared $target_id metadata: $declared_env" >&2
      exit 2
    }
  done
fi
target_binary=$(jq -er --arg name "$binary_env" '.[0].Config.Env | map(select(startswith($name + "="))) | .[0] | sub("^[^=]*="; "")' "$prep/image-inspect.json")
target_source_archive=$(jq -er --arg name "$archive_env" '.[0].Config.Env | map(select(startswith($name + "="))) | .[0] | sub("^[^=]*="; "")' "$prep/image-inspect.json")
[[ -n "$target_source_archive" ]] || {
  echo "$target_id: no source archive; source proof unavailable" >&2
  exit 2
}
case "$proof_kind" in
  ""|derived-source-tree) ;;
  *) echo "$target_id: unknown source proof kind $proof_kind" >&2; exit 2 ;;
esac
if [[ "$proof_kind" == derived-source-tree ]]; then
  [[ "$proof_nar_sri" == sha256-* && -n "$proof_revision" ]] || {
    echo "$target_id: derived source tree lacks a pinned revision or tree hash; source proof unavailable" >&2
    exit 2
  }
fi
write_host_receipt "$raw/host-measured.json"

# The collector reads its ownership receipt from a read-only copy: the container being measured
# must not be able to rewrite the receipt that authorizes writing to the terminal it drives.
cp "$raw/host-measured.json" "$prep/receipt/host-measured.json"

# A mux colour negative needs the outer terminal's own placed record at this exact version (#33041).
# The container cannot read content/, so that record's facts are copied into the run. Which record is not
# simply the newest one: a hand-picked follow-up decides only the tests it names, so scripts/outer-record-select.jq
# picks the newest run that selected and decided a full run and cites that run's own recordPath and runId
# (#44173, @cpo/term 74be4607). With none placed, or only follow-ups, the file says so and the colour rows
# stay open with that reason.
if [[ -n "$mux_kind" ]]; then
  # Copied out through stored-files.ts: a small checkout has these records only in Git (#47859).
  outer_root=$(mktemp -d)
  OUTER_ROOT="$outer_root" OUTER_NAME="$target_id-$target_version" bun --cwd "$vendor_root" -e '
    import {mkdirSync,writeFileSync} from "node:fs";
    import {dirname,join,relative} from "node:path";
    import {CONTENT_DIR,readStored,RUN_DIRS,storedRuns} from "./packages/admin/stored-files.ts";
    for (const path of storedRuns(CONTENT_DIR)) {
      const recordPath=relative(dirname(CONTENT_DIR),path);
      if (!recordPath.startsWith(`content/${RUN_DIRS.term}/${process.env.OUTER_NAME}-linux-`)) continue;
      const copy=join(process.env.OUTER_ROOT,recordPath);
      mkdirSync(dirname(copy),{recursive:true});
      writeFileSync(copy,readStored(path));
    }
  '
  outer_records=()
  for record in "$outer_root/content/probes-apps/$target_id-$target_version-linux-"*.json; do
    [[ -e "$record" ]] && outer_records+=("$record")
  done
  if (( ${#outer_records[@]} )); then
    jq -n --arg root "$outer_root/" -f "$script_dir/outer-record-select.jq" \
      "${outer_records[@]}" > "$raw/outer-colour-record.json"
  else
    jq -n --arg glob "content/probes-apps/$target_id-$target_version-linux-*.json" \
      '{missing: "no placed outer-terminal record matches \($glob)"}' > "$raw/outer-colour-record.json"
  fi
  rm -r "$outer_root"
fi

outer_image_control_env=()
if [[ -n "$mux_kind" && -n "${TERMINFO_OUTER_IMAGE_CONTROL_RUN:-}" ]]; then
  extract_outer_image_control_record "$TERMINFO_OUTER_IMAGE_CONTROL_RUN" "$prep/receipt/outer-image-control.json"
  outer_image_control_env=(--env "TERMINFO_OUTER_IMAGE_CONTROL_RECORD=/receipt/outer-image-control.json")
fi
outer_kitty_anim_control_env=()
if [[ ( -n "$mux_kind" || "$target_id" != kitty ) && -n "${TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RUN:-}" ]]; then
  extract_outer_kitty_animation_control_record "$TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RUN" "$prep/receipt/outer-kitty-animation-control.json"
  outer_kitty_anim_control_env=(--env "TERMINFO_OUTER_KITTY_ANIMATION_CONTROL_RECORD=/receipt/outer-kitty-animation-control.json")
fi
outer_kitty_bytes_control_env=()
if [[ ( "$mux_kind" == screen || "$mux_kind" == tmux ) && -n "${TERMINFO_OUTER_KITTY_BYTES_CONTROL_RUN:-}" ]]; then
  extract_outer_kitty_bytes_control_record "$TERMINFO_OUTER_KITTY_BYTES_CONTROL_RUN" "$prep/receipt/outer-kitty-bytes-control.json"
  outer_kitty_bytes_control_env=(--env "TERMINFO_OUTER_KITTY_BYTES_CONTROL_RECORD=/receipt/outer-kitty-bytes-control.json")
fi
outer_kitty_sync_control_env=()
if [[ "$mux_kind" == screen && -n "${TERMINFO_OUTER_KITTY_SYNC_CONTROL_RUN:-}" ]]; then
  extract_outer_kitty_sync_control_record "$TERMINFO_OUTER_KITTY_SYNC_CONTROL_RUN" "$prep/receipt/outer-kitty-sync-control.json"
  outer_kitty_sync_control_env=(--env "TERMINFO_OUTER_KITTY_SYNC_CONTROL_RECORD=/receipt/outer-kitty-sync-control.json")
fi
outer_kitty_color_scheme_control_env=()
if [[ "$mux_kind" == screen && -n "${TERMINFO_OUTER_KITTY_COLOR_SCHEME_CONTROL_RUN:-}" ]]; then
  extract_outer_kitty_color_scheme_control_record "$TERMINFO_OUTER_KITTY_COLOR_SCHEME_CONTROL_RUN" "$prep/receipt/outer-kitty-color-scheme-control.json"
  outer_kitty_color_scheme_control_env=(--env "TERMINFO_OUTER_KITTY_COLOR_SCHEME_CONTROL_RECORD=/receipt/outer-kitty-color-scheme-control.json")
fi
outer_kitty_commands_control_env=()
if [[ -n "$mux_kind" && -n "${TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RUN:-}" ]]; then
  extract_outer_kitty_commands_control_record "$TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RUN" "$prep/receipt/outer-kitty-commands-control.json"
  outer_kitty_commands_control_env=(--env "TERMINFO_OUTER_KITTY_COMMANDS_CONTROL_RECORD=/receipt/outer-kitty-commands-control.json")
fi
xterm_trace_control_env=()
if [[ "$target_id" == xterm && "$preset" == default && -z "$mux_kind" && -n "${TERMINFO_XTERM_TRACE_CONTROL_RUN:-}" ]]; then
  extract_xterm_trace_control_record "$TERMINFO_XTERM_TRACE_CONTROL_RUN" "$prep/receipt/xterm-trace-control.json"
  xterm_trace_control_env=(--env "TERMINFO_XTERM_TRACE_CONTROL_RECORD=/receipt/xterm-trace-control.json")
fi
ghostty_parser_control_env=()
if [[ "$target_id" == ghostty && "$preset" == default && -z "$mux_kind" ]]; then
  if [[ -n "${TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD:-}" ]]; then
    [[ -r "$TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD" ]] || {
      echo "Ghostty parser control record not readable: $TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD" >&2
      exit 2
    }
    cp "$TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD" "$prep/receipt/ghostty-osc-parser-control.json"
  else
    ghostty_parser_out=$(
      cd "$code_root"
      nix build --no-link --print-out-paths ".#ghostty-osc-parser" --option max-jobs 2 --option cores 2
    ) || {
      echo "Failed to build .#ghostty-osc-parser from $code_root" >&2
      exit 2
    }
    "$ghostty_parser_out/bin/ghostty-osc-parser" > "$prep/receipt/ghostty-osc-parser-control.json" || {
      echo "Failed to run ghostty-osc-parser control program" >&2
      exit 2
    }
  fi
  install -m 0600 "$prep/receipt/ghostty-osc-parser-control.json" "$raw/ghostty-osc-parser-control.json"
  ghostty_parser_control_env=(--env "TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD=/receipt/ghostty-osc-parser-control.json")
fi
xterm_configure_flags_env=()
if [[ "$target_id" == xterm ]]; then
  xterm_configure_flags=$(jq -er '.[0].Config.Env | map(select(startswith("TERMINFO_XTERM_CONFIGURE_FLAGS="))) | .[0] // "" | sub("^[^=]*="; "")' "$prep/image-inspect.json")
  if [[ -n "$xterm_configure_flags" ]]; then
    xterm_configure_flags_env=(--env "TERMINFO_XTERM_CONFIGURE_FLAGS=$xterm_configure_flags")
  fi
fi

# The run user is the INVOKING user, never the image's declared User: docker create overrides it with
# --user (below) so the bind-mounted /out is writable by this process, and a program that then
# resolves the user by uid finds no passwd entry at all - alacritty refuses `pw not found` before it
# can open a window, and ghostty cannot detect a default shell. Generate the two files the image
# cannot carry for a uid it does not know, and mount them read-only. ONE binding (@cto 2026-10-06,
# 27892): this uid/gid feeds --user, the private /home/runner tmpfs and both files, and the shell is
# the image's own entrypoint rather than a guessed path.
run_uid=$(id -u)
run_gid=$(id -g)
[[ "$run_uid" != 0 ]] || { echo "Refusing root run user" >&2; exit 2; }
container_shell=$(jq -er '.[0].Config.Entrypoint[0]' "$prep/image-inspect.json") || {
  echo "Loaded image declares no entrypoint, so the run user has no shell" >&2; exit 2;
}
[[ "$container_shell" == /* ]] || {
  echo "Loaded image entrypoint is not an absolute shell path: $container_shell" >&2; exit 2;
}
resolve_container_identity "$run_uid" "$run_gid" || exit 2
printf '%s:x:%s:%s:terminfo run user:/home/runner:%s\n' "$container_name" "$container_uid" "$container_gid" "$container_shell" > "$prep/passwd"
printf '%s:x:%s:\n' "$container_name" "$container_gid" > "$prep/group"
chmod 0644 "$prep/passwd" "$prep/group"

selection_env=()
[[ "$probe_ids" == null ]] || selection_env=(--env "TERMINFO_PROBE_IDS=$probe_ids")
# The one-time sentinel-grace sizing pass widens the post-DA1 read; forward it only when the host
# asked for it, so an ordinary collection keeps the measured floor.
grace_env=()
[[ -z "${TERMINFO_SENTINEL_GRACE_MS:-}" ]] || grace_env=(--env "TERMINFO_SENTINEL_GRACE_MS=$TERMINFO_SENTINEL_GRACE_MS")
rootless_env=()
[[ -z "$rootless_host_uid" ]] || rootless_env=(--env "TERMINFO_ROOTLESS_HOST_UID=$rootless_host_uid")
# The declared locale every collector-owned terminal launch runs under (28752): the container's
# shell, the terminal and the collector all inherit ONE value, so a run's decode context is pinned
# rather than whatever the launching shell happened to carry. Recorded in observed.json below.
# #38538 (@cto 08154baf): container_cap_args is empty on rootful and (--cap-add SETGID) only on verified
# rootless, because xterm calls initgroups when getpwuid(0) resolves and that needs CAP_SETGID in the userns.
# #44175: the one declaration of a setting the launch turns on (empty when the target has none).
non_default_setting_key=$target_id
if [[ "$target_id" == xterm && "$preset" == trace ]]; then
  non_default_setting_key=xterm-trace
fi
non_default_setting_declaration=$(jq -c --arg id "$non_default_setting_key" '.[$id] // empty' \
  "$vendor_root/packages/admin/src/non-default-settings.json")
if [[ "$target_id" == wezterm ]]; then
  non_default_setting_declaration=$(wezterm_setting_declaration "$non_default_setting_declaration" "$probe_ids" "$mux_kind")
fi
theme_files_declaration=$(jq -ce '.["kitty-theme-files"]' "$vendor_root/packages/admin/src/non-default-settings.json")
ghostty_theme_declaration=$(jq -ce '.["ghostty-theme"]' "$vendor_root/packages/admin/src/non-default-settings.json")
container_id=$(docker create --user "$container_user" --network none --read-only \
  --cap-drop ALL "${container_cap_args[@]}" --security-opt no-new-privileges --pids-limit 128 --memory 2g --cpus 2 \
  --tmpfs "/tmp:rw,nosuid,nodev,mode=1777" \
  --tmpfs "/home/runner:rw,nosuid,nodev,uid=$container_uid,gid=$container_gid,mode=0700" \
  --mount "type=bind,src=$raw,dst=/out" \
  --mount "type=bind,src=$prep/receipt,dst=/receipt,readonly" \
  --mount "type=bind,src=$prep/passwd,dst=/etc/passwd,readonly" \
  --mount "type=bind,src=$prep/group,dst=/etc/group,readonly" \
  --env "LC_ALL=C.UTF-8" \
  --env "TERMINFO_RUN_ID=$run_id" --env "TERMINFO_CAPTURE_RUN_ID=${TERMINFO_CAPTURE_RUN_ID:-}" --env "TERMINFO_IMAGE_ID=$image_id" \
  --env "TERMINFO_CLIPBOARD_PROFILE=$clipboard_profile" "${selection_env[@]}" \
  --env "TERMINFO_MUX_KIND=$mux_kind" --env "TERMINFO_MUX_PROFILE=$mux_profile" \
  --env "TERMINFO_DUMP_COMMANDS=${TERMINFO_DUMP_COMMANDS:-}" \
  --env "TERMINFO_TARGET_ID=$target_id" --env "TERMINFO_TARGET_PRESET=$preset" \
  --env "TERMINFO_NON_DEFAULT_SETTING_DECLARATION=$non_default_setting_declaration" \
  --env "TERMINFO_THEME_FILES_DECLARATION=$theme_files_declaration" \
  --env "TERMINFO_GHOSTTY_THEME_DECLARATION=$ghostty_theme_declaration" \
  --env "TERMINFO_TARGET_BINARY=$target_binary" --env "TERMINFO_TARGET_VERSION=$target_version" \
  --env "TERMINFO_TARGET_SOURCE_URL=$source_url" --env "TERMINFO_TARGET_SOURCE_SRI=$source_sri" \
  --env "TERMINFO_TARGET_SOURCE_ARCHIVE=$target_source_archive" \
  --env "TERMINFO_TARGET_SOURCE_KIND=$proof_kind" \
  --env "TERMINFO_TARGET_SOURCE_NAR_SRI=$proof_nar_sri" \
  --env "TERMINFO_TARGET_SOURCE_REVISION=$proof_revision" \
  "${grace_env[@]}" "${rootless_env[@]}" "${outer_image_control_env[@]}" "${outer_kitty_anim_control_env[@]}" "${outer_kitty_bytes_control_env[@]}" "${outer_kitty_sync_control_env[@]}" "${outer_kitty_color_scheme_control_env[@]}" "${outer_kitty_commands_control_env[@]}" \
  "${xterm_trace_control_env[@]}" "${xterm_configure_flags_env[@]}" "${ghostty_parser_control_env[@]}" \
  --env "TERMINFO_DISPOSABLE_RECEIPT=/receipt/host-measured.json" \
  "$image_id")
echo "$container_id" > "$prep/container-id.txt"
# 37384: a death between create and the explicit rm below (a signal, a failing step under `set -e`) leaves an exited
# container referencing the probe image, which every later image-cache sweep must work around. Remove only this run's
# own container; the explicit rm clears the variable, so the normal path stays quiet.
container_cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$container_id" ]]; then
    docker stop --time 5 "$container_id" >/dev/null 2>&1 || true
    docker rm "$container_id" > "$prep/docker-rm-trap.txt" 2>&1 ||
      echo "Could not remove owned container $container_id; see $prep/docker-rm-trap.txt" >&2
  fi
  exit "$status"
}
trap container_cleanup EXIT
attach_status=0
timeout "$CONTAINER_ATTACH_TIMEOUT_SECONDS" docker start --attach "$container_id" > "$prep/container-stdout.log" 2>"$prep/container-stderr.log" || attach_status=$?
if [[ "$attach_status" != 0 ]]; then
  if [[ "$(docker inspect "$container_id" --format '{{.State.Running}}')" == true ]]; then
    if ! docker stop --time 5 "$container_id" > "$prep/stop.txt" 2>&1; then
      echo "Could not stop owned container $container_id; see $prep/stop.txt" >&2
    fi
  fi
fi
docker inspect "$container_id" > "$prep/container-inspect.json"
exit_code=$(jq -er '.[0].State.ExitCode' "$prep/container-inspect.json")
logs_status=0
docker logs "$container_id" > "$prep/docker-stdout.log" 2>"$prep/docker-stderr.log" || logs_status=$?
docker rm "$container_id" > "$prep/docker-rm.txt"
container_id=
[[ "$logs_status" == 0 ]] || {
  echo "Could not preserve Docker logs for $container_id (status $logs_status)" >&2
  exit 2
}
# The collector was judged by the read-only copy; if the container rewrote the writable one the
# run's authorization is not the host's, so the receipt and the run are both refused.
cmp -s "$raw/host-measured.json" "$prep/receipt/host-measured.json" || {
  echo "Container rewrote the host-measured receipt; run invalid" >&2; exit 2;
}
if [[ "$exit_code" != 0 || ! -f "$raw/observed.json" ]]; then
  if completed_batch_survives_attach_timeout "$exit_code" "$raw"; then
    echo "Container attach budget ended (exit 143) after a completed batch; judging from retained receipts at $run_dir" >&2
  else
    echo "$(container_failure "$attach_status" "$exit_code"); raw artifacts preserved at $run_dir" >&2
    cat "$prep/container-stderr.log" >&2
    exit 2
  fi
fi
[[ -r "$raw/container-receipt.json" ]] || {
  echo "Container exited without its runtime receipt; run invalid" >&2; exit 2;
}
jq -e --arg run "$run_id" '.runId == $run' "$raw/observed.json" >/dev/null || {
  echo "Raw observation run ID differs from host run ID" >&2; exit 2;
}
probe_sha=$(sha256sum "$raw/v3-capture.json" | cut -d ' ' -f 1)
jq -e --arg run "$(jq -er .probeRunId "$raw/observed.json")" --arg sha "$probe_sha" \
  '.probeRun.runId == $run and .probeRun.sha256 == $sha' "$raw/container-receipt.json" >/dev/null || {
  echo "Raw schema-4 capture differs from container receipt" >&2; exit 2;
}
jq -e --slurpfile run "$raw/v3-capture.json" \
  '($run[0] | if .subject.kind == "mux" then .outerApp.provenance.executable
              else .provenance.executable end) as $executable |
   .executable.path == $executable.path and
   .executable.sha256 == $executable.sha256' \
  "$raw/container-receipt.json" >/dev/null || {
  echo "Retained schema-4 capture executable differs from measured container ELF" >&2; exit 2;
}
source_sha=$(jq -er .sourceArtifact.sha256 "$raw/container-receipt.json")
source_sri=$(nix hash convert --hash-algo sha256 --to sri "$source_sha")
[[ "$source_sri" == "$(jq -er .sourceArtifact.sri "$raw/host-measured.json")" ]] || {
  echo "Runtime $target_id source archive differs from the declared source proof: $source_sri" >&2
  exit 2
}
clipboard_sha=$(sha256sum "$raw/clipboard-fixture.json" | cut -d ' ' -f 1)
jq -e --arg run "$run_id" --arg profile "$clipboard_profile" \
  '.runId == $run and .profile == $profile' "$raw/clipboard-fixture.json" >/dev/null || {
  echo "Retained clipboard fixture has wrong run ID or profile" >&2; exit 2;
}
jq -e --arg run "$run_id" --arg profile "$clipboard_profile" --arg sha "$clipboard_sha" \
  '.clipboardFixture.runId == $run and .clipboardFixture.profile == $profile and
   .clipboardFixture.sha256 == $sha' "$raw/container-receipt.json" >/dev/null || {
  echo "Container clipboard fixture differs from exact retained receipt" >&2; exit 2;
}
TERMINFO_PROBE_HASH="$suite_hash" TERMINFO_SOURCE_REVISION="$source_revision" \
TERMINFO_CAPTURE_RAW="$raw/v3-capture.json" TERMINFO_CAPTURE_OUTPUT="$raw" bun --cwd "$vendor_root" -e '
  import {readFileSync,writeFileSync} from "node:fs";
  import {join} from "node:path";
  import {readRetainedDaemonProbeResponse,finalizeCollectedDraft} from "./packages/terminfo.dev/src/daemon-client.ts";
  const directory=process.env.TERMINFO_CAPTURE_OUTPUT;
  const retained=await readRetainedDaemonProbeResponse(new Response(readFileSync(process.env.TERMINFO_CAPTURE_RAW)),{directory:join(directory,"http-responses")});
  if(retained.kind==="empty-selection") throw new Error("Empty selection where a capture was required");
  const run=finalizeCollectedDraft(retained.run);
  const path=join(directory,"v3-run.draft.json");
  writeFileSync(path,JSON.stringify(run,null,2)+"\n",{flag:"wx",mode:0o600});
  console.error("Collected current schema-4 run");
'
compose_receipt "$raw/host-measured.json" "$raw/container-receipt.json" "$raw/run-receipt.json" "$raw/v3-run.draft.json"
echo "$run_dir"
