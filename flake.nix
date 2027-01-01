{
  # Terminfo's Linux visual-probe images, built by scripts/linux-container-run.sh from this checkout.
  #
  # Moved from the hh-dev flake (hh-dev e0b0f73212f4 removed them; @cto 0122cfee, 40811799, #41606).
  # Every binding below the `pkgs` import is copied VERBATIM from hh-dev 68e6d2d592f1:flake.nix, and
  # flake.lock pins nixpkgs and flake-utils to the revisions hh-dev's lock held there, so each image's
  # drvPath equals the one hh-dev produced. Only the definitions the image builders reach are copied:
  # safeBun's wrapper still names the Recall model and Playwright browsers because changing it would
  # change every image's bytes. Edit a builder here as Terminfo's own code from now on;
  # scripts/linux-flake-outputs.test.ts fails when an image output the launcher can request is gone.
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };
        # Yrd requires Bun 1.4.2 or later for transferring extra file descriptors
        # to subprocesses; 1.4.3 adds `bun check`, the built-in type checker
        # (28592); 1.4.4 fixes the macOS Bun.spawn terminal hang (oven-sh/bun
        # #42171, #30737); 1.4.5 is the current patch release. Pin the official
        # archives here so every devshell uses
        # the declared runtime instead of an undeclared user-profile Bun
        # shadowing the flake (@hh/tooling/22388).
        safeBunVersion = "1.4.5";
        safeBunSource =
          asset: hash:
          pkgs.fetchurl {
            url = "https://github.com/oven-sh/bun/releases/download/bun-v${safeBunVersion}/${asset}.zip";
            inherit hash;
          };
        safeBunSources = {
          "aarch64-darwin" =
            safeBunSource "bun-darwin-aarch64" "sha256-tda8LhPK8U5XyJZh6J79Bz/xYWW0G/5DiCYWQQYJzRA=";
          "aarch64-linux" =
            safeBunSource "bun-linux-aarch64" "sha256-GGVqO/DqVkH1eWrkITt1JVV5pwoP3tLzN5M3hVaM34Q=";
          "x86_64-darwin" =
            safeBunSource "bun-darwin-x64-baseline" "sha256-+wEhc5p+gOdRG2v+TSEWQitIuhigE6yt7wxCU0jpWJE=";
          "x86_64-linux" =
            safeBunSource "bun-linux-x64" "sha256-lFWbO1KJlaSUUvnyQEzsdPLv19BuCgAKjNIUsCw2Zus=";
        };
        # Patchelf 0.18/0.19 corrupt this official Bun ELF; 0.15.2 preserves
        # its dynamic layout with the same loader and C++ RPATH (#29502).
        # Keep this build-time tool local to Bun until a newer patcher passes
        # the executable and native-addon probes; it is not a profile tool.
        bunPatchelf = pkgs.patchelf.overrideAttrs (_previous: {
          version = "0.15.2";
          src = pkgs.fetchurl {
            url = "https://github.com/NixOS/patchelf/releases/download/0.15.2/patchelf-0.15.2.tar.bz2";
            hash = "sha256-F3RfVkFZyOIo/EEtplogSLhGxLa0Igt3y/IkFuAvLXw=";
          };
        });
        # Recall's vault embedding model (@ag/recall/three-dark-search-paths, D4): EmbeddingGemma-300M-Q8_0 at a pinned
        # upstream revision, with the digest Recall's contract pins (vault-embed-model.ts). A fixed-output fetch, so
        # nothing downloads at run time and another file fails the build.
        recallEmbedModel = pkgs.fetchurl {
          name = "embeddinggemma-300M-Q8_0.gguf";
          url = "https://huggingface.co/ggml-org/embeddinggemma-300M-GGUF/resolve/0f741b5a6585bd53aeb15cd1372c56f2a0f65e12/embeddinggemma-300M-Q8_0.gguf";
          sha256 = "b5ce9d77a3fc4b3b39ccb5643c36777911cc4eb46a66962eadfa3f5f60490d63";
        };
        safeBun = pkgs.bun.overrideAttrs (
          _finalAttrs: previousAttrs: {
            version = safeBunVersion;
            src = safeBunSources.${system} or (throw "Bun ${safeBunVersion} is unsupported on ${system}");
            passthru = previousAttrs.passthru // {
              sources = safeBunSources;
            };
            nativeBuildInputs = (previousAttrs.nativeBuildInputs or [ ]) ++ [ pkgs.makeWrapper ];
            preFixup = (previousAttrs.preFixup or "") + ''
              export PATH="${bunPatchelf}/bin:$PATH"
            '';
            # Native watcher addons need transitive libstdc++ lookup without
            # LD_LIBRARY_PATH. Configure that lookup in the existing autoPatchelf
            # pass rather than rewriting the ELF again after fixup.
            appendRunpaths = (previousAttrs.appendRunpaths or [ ]) ++
              pkgs.lib.optionals pkgs.stdenvNoCC.hostPlatform.isLinux [
                (pkgs.lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib ])
              ];
            patchelfFlags = (previousAttrs.patchelfFlags or [ ]) ++
              pkgs.lib.optionals pkgs.stdenvNoCC.hostPlatform.isLinux [ "--force-rpath" ];
            postPatchelf =
              (previousAttrs.postPatchelf or "")
              # Wrap only after the existing binary patching has finished.
              # RECALL_EMBED_MODEL: every Recall process (agent search, the hourly index job, hooks) runs on this Bun.
              # LD_LIBRARY_PATH (Linux only): node-llama-cpp's prebuilt binding, Recall's embedder, needs libstdc++ and
              # carries its own RUNPATH, so the DT_RPATH above does not reach it (Recall slice 5, 2026-11-03:
              # ERR_DLOPEN_FAILED "libstdc++.so.6"). Prefixed with the runtime appendRunpaths already names; on Darwin
              # the binding uses the system C++ runtime.
              + ''
                wrapProgram "$out/bin/bun" --set-default SSL_CERT_FILE "${caBundle}" \
                  --set-default RECALL_EMBED_MODEL "${recallEmbedModel}"${
                    pkgs.lib.optionalString pkgs.stdenvNoCC.hostPlatform.isLinux
                      " \\\n  --prefix LD_LIBRARY_PATH : \"${pkgs.lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib ]}\""
                  }${
                    pkgs.lib.optionalString (system == "x86_64-linux")
                      " --set-default PLAYWRIGHT_BROWSERS_PATH \"${frameBrowsers}\" --set-default FONTCONFIG_FILE \"${frameFontconfig}\""
                  }
              '';
          }
        );
        # Shell hooks and Bun profile defaults share this filtered package.
        # Keep it local: a nixpkgs-wide override rebuilds unrelated tools (#29502).
        caCertificates = pkgs.cacert.override {
          blacklist = [ "Comodo AAA Services root" ];
          # NSS removed G3, but Bun 1.4.3 still has it built in. Preserve the
          # rejected trust record so absence cannot restore that root (#30485).
          extraCertificateFiles = [ ./nix/emsign-g3-distrusted.pem ];
        };
        caBundle = "${caCertificates}/etc/ssl/certs/ca-bundle.crt";
        # Playwright 1.65.0's chromium-headless-shell is revision 1254
        # (158.0.8127.18), shared by the repo root and Hallo. The vendored
        # silvery package still pins Playwright 1.64.1, whose shell is revision
        # 1248 (156.0.8078.4) — the unchanged build 1.64.0/1.64.1 selected — so
        # that build stays below as the legacy pair and the linkFarm carries both.
        # Reuse the recipe from the locked nixpkgs (flake.lock; pkgs/development/
        # web/playwright/chromium-headless-shell.nix) so autoPatchelfHook and its
        # runtime libraries stay together. Only the Playwright-selected source
        # changes. tools/frame-browser-pin.guard.test.ts fails when the root
        # Playwright moves without it.
        frameBrowserRevision = "1254";
        frameBrowserVersion = "158.0.8127.18";
        frameBrowser = pkgs.playwright-driver.components."chromium-headless-shell".overrideAttrs (_: {
          name = "playwright-chromium-headless-shell-${frameBrowserVersion}";
          src = pkgs.fetchzip {
            url = "https://cdn.playwright.dev/builds/cft/${frameBrowserVersion}/linux64/chrome-headless-shell-linux64.zip";
            hash = "sha256-CJB0HhSaPLj84F9wPn633mn4JzR6IyJcW4QK21YSMnY=";
            stripRoot = false;
          };
        });
        # vendor/silvery's Playwright 1.64.1 (same recipe, its selected build).
        legacyFrameBrowserRevision = "1248";
        legacyFrameBrowserVersion = "156.0.8078.4";
        legacyFrameBrowser = frameBrowser.overrideAttrs (_: {
          name = "playwright-chromium-headless-shell-${legacyFrameBrowserVersion}";
          src = pkgs.fetchzip {
            url = "https://cdn.playwright.dev/builds/cft/${legacyFrameBrowserVersion}/linux64/chrome-headless-shell-linux64.zip";
            hash = "sha256-Qiz/wZA9AsYfqsEej5zfNxVcieu20J2m4XVFRA34Bi4=";
            stripRoot = false;
          };
        });
        # Hightea's Playwright 1.65.1 selects revision 1255 (159.0.8154.6). Seats run its suites with
        # this store as PLAYWRIGHT_BROWSERS_PATH, so without it every shot test refused "Executable
        # doesn't exist" outside Hightea's own shell (@design/review 8df29434, 2026-12-04).
        highteaFrameBrowserRevision = "1255";
        highteaFrameBrowserVersion = "159.0.8154.6";
        highteaFrameBrowser = frameBrowser.overrideAttrs (_: {
          name = "playwright-chromium-headless-shell-${highteaFrameBrowserVersion}";
          src = pkgs.fetchzip {
            url = "https://cdn.playwright.dev/builds/cft/${highteaFrameBrowserVersion}/linux64/chrome-headless-shell-linux64.zip";
            hash = "sha256-pcaNqbYfyrcgiDvpZJKSpVzF1byesfwDzJBNk5Srh9Q=";
            stripRoot = false;
          };
        });
        frameBrowsers = pkgs.linkFarm "playwright-browsers-1.64.1-1.65.1" [
          {
            name = "chromium_headless_shell-${highteaFrameBrowserRevision}";
            path = highteaFrameBrowser;
          }
          {
            name = "chromium_headless_shell-${frameBrowserRevision}";
            path = frameBrowser;
          }
          {
            name = "chromium_headless_shell-${legacyFrameBrowserRevision}";
            path = legacyFrameBrowser;
          }
        ];
        frameFontDirectories = [ pkgs.dejavu_fonts pkgs.jetbrains-mono pkgs.inter ];
        # #37818: the app's stack is "Inter", system-ui, ... and Inter was not in this set, so
        # Chromium resolved system-ui per node (DejaVu Math TeX Gyre on one title, JetBrains Mono
        # on two others; @dev/2 measured it 2026-11-22). makeFontsConf carries no generic aliases
        # and /etc/fonts/conf.d does not exist in this shell, so monospace itself resolved to a
        # proportional face; these match rules are the only binding, and they name every face.
        frameFontconfig = pkgs.writeText "hh-frame-fonts.conf" ''
          <?xml version="1.0"?>
          <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
          <fontconfig>
            <include ignore_missing="no">${pkgs.makeFontsConf { fontDirectories = frameFontDirectories; }}</include>
            <match target="pattern">
              <test qual="any" name="family"><string>system-ui</string></test>
              <edit name="family" mode="assign" binding="same"><string>Inter</string></edit>
            </match>
            <match target="pattern">
              <test qual="any" name="family"><string>sans-serif</string></test>
              <edit name="family" mode="assign" binding="same"><string>Inter</string></edit>
            </match>
            <match target="pattern">
              <test qual="any" name="family"><string>monospace</string></test>
              <edit name="family" mode="assign" binding="same"><string>JetBrains Mono</string></edit>
            </match>
            <match target="pattern">
              <test qual="any" name="family"><string>serif</string></test>
              <edit name="family" mode="assign" binding="same"><string>DejaVu Serif</string></edit>
            </match>
          </fontconfig>
        '';
        # Second fontconfig for text.wide.emoji-flags alone (#34529 Piece 86 B): the present fontconfig
        # plus Noto Color Emoji from pinned nixpkgs as the LAST fallback. Default FONTCONFIG_FILE stays frameFontconfig.
        frameFontconfigWithEmoji = pkgs.writeText "hh-frame-fonts-emoji.conf" ''
          <?xml version="1.0"?>
          <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
          <fontconfig>
            <include ignore_missing="no">${frameFontconfig}</include>
            <include ignore_missing="no">${pkgs.makeFontsConf { fontDirectories = [ pkgs.noto-fonts-color-emoji ]; }}</include>
            <match target="pattern">
              <edit name="family" mode="append_last" binding="weak"><string>Noto Color Emoji</string></edit>
            </match>
          </fontconfig>
        '';
        kittyCurrentArchiveUrl = "https://github.com/kovidgoyal/kitty/releases/download/v0.51.1/kitty-0.51.1-x86_64.txz";
        kittyCurrentArchiveHash = "sha256-0wm+l48Bfb3MyuF10oEJL+/nyLxkR4+mIFgWBKsLU8A=";
        kittyBaselineArchiveUrl = "https://github.com/kovidgoyal/kitty/archive/refs/tags/v0.46.2.tar.gz";
        # Extracting this archive reproduces the locked pkgs.kitty.src NAR hash
        # sha256-x+jBQrg3Iaj6PLMF1hIjS46odxv5GxPMcvC9JddYCHo=.
        kittyBaselineArchiveHash = "sha256-JcpnJdorCdV05XHK1EKSraonjRVKiSISB721mIhMEz4=";
        kittyBaselineArchive = pkgs.fetchurl {
          url = kittyBaselineArchiveUrl;
          hash = kittyBaselineArchiveHash;
        };
        kittyOfficial = pkgs.stdenvNoCC.mkDerivation {
          pname = "kitty-official-binary";
          version = "0.51.1";
          src = pkgs.fetchurl {
            url = kittyCurrentArchiveUrl;
            hash = kittyCurrentArchiveHash;
          };
          dontUnpack = true;
          nativeBuildInputs = with pkgs; [ autoPatchelfHook gnutar xz ];
          buildInputs = with pkgs; [
            stdenv.cc.cc.lib
            libx11
            libxcursor
            libxcb
            dbus
            fontconfig
            libuuid
            ncurses
            sqlite
          ];
          appendRunpaths = [ "${pkgs.libGL}/lib" ];
          dontAutoPatchelf = true;
          installPhase = ''
            runHook preInstall
            mkdir -p "$out"
            tar -xJf "$src" -C "$out"
            runHook postInstall
          '';
          # After patching, record the archive and the patched native module termless's kitty bridge loads, so its
          # native-mode check follows a nixpkgs re-patch with no hand-typed sha (34034). A kitty bump changes
          # kittyCurrentArchiveHash here and reviewedArchiveHash in vendor/termless/packages/kitty/build/layout.nix.
          postFixup = ''
            autoPatchelf "$out/lib" "$out/bin/kitty" "$out/bin/slangc"
            patchelf --set-interpreter "${pkgs.stdenv.cc.bintools.dynamicLinker}" "$out/bin/kitten"
            module=lib/kitty-extensions/kitty.fast_data_types.so
            test -f "$out/$module"
            mkdir -p "$out/share/termless"
            printf '{"schemaVersion": 1, "archiveUrl": "%s", "archiveHash": "%s", "nativeModulePath": "%s", "nativeModuleSha256": "%s"}\n' \
              "${kittyCurrentArchiveUrl}" "${kittyCurrentArchiveHash}" "$module" "$(sha256sum "$out/$module" | cut -d ' ' -f 1)" \
              > "$out/share/termless/kitty-native-identity.json"
          '';
          meta = {
            description = "Pinned upstream Kitty GUI bundle for real-app visual tests";
            homepage = "https://sw.kovidgoyal.net/kitty/";
            mainProgram = "kitty";
            platforms = [ "x86_64-linux" ];
          };
        };
        screenCurrent = pkgs.screen.overrideAttrs (old: {
          version = "5.0.3";
          src = pkgs.fetchurl {
            url = "https://ftp.gnu.org/gnu/screen/screen-5.0.3.tar.gz";
            hash = "sha256-lByY/+zcpL/0u9HNbwj70YlnNTr/xGUhBAqZna+9OaI=";
          };
        });
        tmuxCurrent =
          let
            version = "3.8a";
          in
          pkgs.tmux.overrideAttrs {
            inherit version;
            src = pkgs.fetchurl {
              url = "https://github.com/tmux/tmux/releases/download/${version}/tmux-${version}.tar.gz";
              hash = "sha256-+r8pry1p4nYPPQeu2RLygZBykKJexEWeMeS4z/FU0Mk=";
            };
          };
        xtermCurrent =
          let
            version = "414";
          in
          pkgs.xterm.overrideAttrs {
            inherit version;
            src = pkgs.fetchurl {
              url = "https://invisible-island.net/archives/xterm/xterm-${version}.tgz";
              hash = "sha256-HFGzH6BeB8xNnxjXKxzrXLe+u2V1EY+Z5v4lOUZ60rQ=";
            };
          };
        # #34529 Piece 54: control-only xterm build from the exact same archive and options plus --enable-trace.
        # Its run carries nonDefaultSetting and can never be placed as xterm's result.
        xtermTrace = xtermCurrent.overrideAttrs (old: {
          configureFlags = (old.configureFlags or [ ]) ++ [ "--enable-trace" ];
        });
        # #34529 Piece 55 step 2: exact Ghostty source archive hash shared between ghostty-visual-default-image
        # and the offline ghostty-osc-parser control program (opens no window, never becomes a run).
        ghosttyDerivedSourceHash = "sha256-1pK7m5/Z8FabgPSlqi266DNmf2PWH97eiLlVWplESG8=";
        ghosttyDerivedSource = pkgs.runCommand "ghostty-${builtins.substring 0 32 (baseNameOf (toString pkgs.ghostty.src))}-derived-source-tar" {
          outputHash = ghosttyDerivedSourceHash;
          outputHashMode = "flat";
          nativeBuildInputs = [ pkgs.gnutar ];
        } ''
          LC_ALL=C tar --sort=name --format=gnu --mtime=@0 --owner=0 --group=0 --numeric-owner -cf $out -C ${pkgs.ghostty.src} .
        '';
        ghosttyOscParser = pkgs.stdenvNoCC.mkDerivation {
          pname = "ghostty-osc-parser";
          version = pkgs.ghostty.version;
          src = ./native/ghostty-osc-parser;
          nativeBuildInputs = [ pkgs.zig pkgs.coreutils ];
          dontConfigure = true;
          buildPhase = ''
            export ZIG_GLOBAL_CACHE_DIR="$TMPDIR/zig-cache"
            export HOME="$TMPDIR"
            source_sha=$(sha256sum "${ghosttyDerivedSource}" | cut -d ' ' -f 1)
            zig build \
              -Dghostty-src="${pkgs.ghostty.src}" \
              -Dghostty-version="${pkgs.ghostty.version}" \
              -Dsource-archive-sha256="$source_sha" \
              -Doptimize=ReleaseSafe \
              --prefix "$out"
          '';
          dontInstall = true;
          meta = {
            description = "Offline Ghostty OSC parser control built from the exact measured pkgs.ghostty.src (#34529 Piece 55)";
            mainProgram = "ghostty-osc-parser";
            platforms = [ "x86_64-linux" ];
          };
        };
        # #38759: herdr as a measured mux context. Upstream publishes a static-pie Linux binary per release and
        # nixpkgs has no herdr, so the release asset is pinned by hash. Independent of the fleet's own herdr (0.9.1).
        herdrCurrent = pkgs.stdenvNoCC.mkDerivation {
          pname = "herdr";
          version = "0.9.5";
          src = pkgs.fetchurl {
            url = "https://github.com/herdrdev/herdr/releases/download/v0.9.5/herdr-linux-x86_64";
            hash = "sha256-FNnovItKngEY13wyJm921GHwm0A0LrI3UpYL2J9Zkp0=";
          };
          dontUnpack = true;
          installPhase = "install -Dm755 $src $out/bin/herdr";
          meta = {
            description = "herdr terminal multiplexer, pinned release binary for terminfo mux contexts";
            homepage = "https://herdr.dev/";
            license = pkgs.lib.licenses.asl20;
            mainProgram = "herdr";
            platforms = [ "x86_64-linux" ];
          };
        };
        mkKittyVisualImage = preset: kittyPackage: archive: archiveUrl: archiveHash: archiveName:
          let
            runnerDir = builtins.getEnv "TERMINFO_LINUX_RUNNER_DIR";
            runnerHash = builtins.getEnv "TERMINFO_LINUX_RUNNER_SHA256";
            runner =
              if runnerDir == "" || runnerHash == "" then
                throw "kitty-visual-${preset}-image requires TERMINFO_LINUX_RUNNER_DIR and TERMINFO_LINUX_RUNNER_SHA256; use scripts/linux-container-run.sh"
              else
                builtins.path {
                  path = builtins.toPath runnerDir;
                  sha256 = runnerHash;
                  name = "terminfo-linux-runner";
                };
            runtimeTools = with pkgs; [
              bash
              coreutils
              curl
              dejavu_fonts
              jetbrains-mono
              harfbuzz.dev # Nixpkgs places hb-shape in dev, not the library output.
              diffutils # cmp verifies the owned clipboard fixture before probing.
              fontconfig
              gnugrep
              gnused # The owned tmux/Screen launcher parses their version output with sed.
              imagemagick
              jq
              mesa
              mesa-demos
              nodejs_24 # Prove the installed CLI's Node-only launcher path.
              screenCurrent # mux outer/probe contexts (30069, #38274): GNU Screen 5.0.3 inside this image.
              tmuxCurrent # Same tmux release in both visual image families (30069).
              herdrCurrent # mux probe context (#38759): herdr 0.9.5, pinned release binary.
              zellij # mux probe context (#38759): Zellij from the pinned nixpkgs.
              iproute2 # ss -xn: pairs an attached herdr client's socket with its server (#38759); herdr lists no clients.
              util-linux # script records the owned PTY separately from JSON output.
              xclip
              xdotool
              xdpyinfo
              xkeyboard_config
              xorg-server
              xwd
              xprop
              dbus
              scrot
              noto-fonts-color-emoji # Visible only via TERMINFO_EMOJI_FONTCONFIG on text.wide.emoji-flags alone (#34529 Piece 86 B).
              xtermCurrent # The owned focus helper (#33305) runs as a second X client; every image needs it, not only the xterm one.
            ];
          in
          if system != "x86_64-linux" then
            throw "kitty-visual-${preset}-image is supported only on x86_64-linux"
          else
            pkgs.dockerTools.buildLayeredImage {
              name = "terminfo-kitty-probe";
              contents = runtimeTools ++ [ kittyPackage safeBun runner ];
              extraCommands = ''
                mkdir -p -m 1777 tmp
                mkdir -p -m 0755 home/runner
                mkdir -p kitty-source
                cp ${archive} kitty-source/${archiveName}
              '';
              config = {
                User = "10001:10001";
                WorkingDir = "/home/runner";
                Entrypoint = [
                  "${pkgs.bash}/bin/bash"
                  "${runner}/linux-container-run.sh"
                  "--inside"
                ];
                Labels = {
                  "org.hallohuman.terminfo.managed" = "1";
                  "org.hallohuman.terminfo.bundle-path-sha256" = builtins.hashString "sha256" runnerDir;
                  "org.hallohuman.terminfo.kitty.preset" = preset;
                  "org.hallohuman.terminfo.kitty.version" = kittyPackage.version;
                  "org.hallohuman.terminfo.kitty.source-url" = archiveUrl;
                  "org.hallohuman.terminfo.kitty.source-sri" = archiveHash;
                };
                Env = [
                  "PATH=${pkgs.lib.makeBinPath (runtimeTools ++ [ kittyPackage safeBun ])}"
                  "KITTY_BINARY=${kittyPackage}/bin/kitty"
                  "KITTY_EXPECTED_VERSION=${kittyPackage.version}"
                  "KITTY_SOURCE_ARCHIVE=/kitty-source/${archiveName}"
                  "KITTY_SOURCE_SRI=${archiveHash}"
                  "KITTY_SOURCE_URL=${archiveUrl}"
                  "TERMINFO_KITTY_PRESET=${preset}"
                  "TERMINFO_RUNNER=${runner}/index.js"
                  "HOME=/home/runner"
                  "FONTCONFIG_FILE=${frameFontconfig}"
                  "TERMINFO_EMOJI_FONTCONFIG=${frameFontconfigWithEmoji}"
                  "TERMINFO_EMOJI_FONT_VERSION=${pkgs.noto-fonts-color-emoji.version}"
                  "LIBGL_DRIVERS_PATH=${pkgs.mesa}/lib/dri"
                  "LD_LIBRARY_PATH=${pkgs.mesa}/lib"
                  "__GLX_VENDOR_LIBRARY_NAME=mesa"
                  "LIBGL_ALWAYS_SOFTWARE=1"
                  "GALLIUM_DRIVER=llvmpipe"
                  "XKB_CONFIG_ROOT=${pkgs.xkeyboard_config}/share/X11/xkb"
                  "LP_NUM_THREADS=2"
                ]
                ++ colorSchemePortalEnv;
              };
            };
        resolveSourceUrl =
          src:
          if src ? url && src.url != "" then
            src.url
          else if src ? urls && src.urls != [ ] then
            builtins.head src.urls
          else if src ? gitRepoUrl && src.gitRepoUrl != "" then
            src.gitRepoUrl
          else
            "";
        resolveSourceSri = src: src.outputHash or "";
        # The desktop's light or dark setting for the mode 2031 row (#34529). About 1 GB of dependencies, so the
        # launcher asks for it only when a run names that row. An image gets it once its app's row is run this way.
        colorSchemePortalEnv = pkgs.lib.optionals (builtins.getEnv "TERMINFO_LINUX_PORTAL" == "1") [
          "TERMINFO_PORTAL=${pkgs.xdg-desktop-portal}/libexec/xdg-desktop-portal"
          "TERMINFO_PORTAL_GTK=${pkgs.xdg-desktop-portal-gtk}"
        ];
        mkVisualImage =
          {
            targetId,
            preset ? "default",
            targetPackage,
            binaryName ? targetId,
            derivedSourceHash ? null,
            extraEnv ? [ ],
            extraCommands ? "",
          }:
          let
            runnerDir = builtins.getEnv "TERMINFO_LINUX_RUNNER_DIR";
            runnerHash = builtins.getEnv "TERMINFO_LINUX_RUNNER_SHA256";
            runner =
              if runnerDir == "" || runnerHash == "" then
                throw "${targetId}-visual-${preset}-image requires TERMINFO_LINUX_RUNNER_DIR and TERMINFO_LINUX_RUNNER_SHA256; use scripts/linux-container-run.sh"
              else
                builtins.path {
                  path = builtins.toPath runnerDir;
                  sha256 = runnerHash;
                  name = "terminfo-linux-runner";
                };
            # The source proof is a FLAT artifact whose bytes the receipt can sha256: either the
            # upstream archive itself, or a DERIVED tar of the target's source TREE. `targetPackage.src`
            # is the archive itself only when its output is a file; a fetchzip/fetchgit src is the NAR of
            # an unpacked TREE, and no file's sha256 equals it, so pairing that tree hash with a tarball
            # URL is a lie (@cto 1100603). ONE mechanism keyed on src's hash mode (@cto 2026-10-06,
            # 27892): a flat src proves itself (xterm); a recursive src is proven by a deterministic tar
            # of the tree, flat-hashed and pinned per target beside the call site.
            srcIsFlat = (targetPackage.src.outputHashMode or "recursive") == "flat";
            sourceRevision = targetPackage.src.rev or "";
            derivedSource =
              if srcIsFlat then
                null
              else if derivedSourceHash == null then
                throw "${targetId}-visual-${preset}-image needs derivedSourceHash: ${targetId}'s src is a recursive tree, so its source proof is a derived tar (recipe beside the pinned hash at the call site)"
              else if sourceRevision == "" then
                throw "${targetId}-visual-${preset}-image has no pinned src.rev: a derived source tree must name the upstream revision, so ${targetId} is refused rather than described with an unprovable source"
              else
                # Fixed-output paths key on name and hash: include the actual input tree so a
                # source bump cannot reuse a tar produced from an older tree with the stale pin.
                pkgs.runCommand "${targetId}-${builtins.substring 0 32 (baseNameOf (toString targetPackage.src))}-derived-source-tar" {
                  outputHash = derivedSourceHash;
                  outputHashMode = "flat";
                  nativeBuildInputs = [ pkgs.gnutar ];
                } ''
                  LC_ALL=C tar --sort=name --format=gnu --mtime=@0 --owner=0 --group=0 --numeric-owner -cf $out -C ${targetPackage.src} .
                '';
            # The receipt NAMES the proof: an ABSENT kind is the flat upstream archive at `url` (today's
            # meaning); "derived-source-tree" is a tar THIS flake built from the upstream TREE at
            # `url`@`revision`, whose `narSri` is the tree hash nix pinned and whose `sha256` is the
            # derived tar's flat hash, checked in-image. A tree without a pinned revision is refused by
            # name here, never described with a plausible value.
            sourceKind = if srcIsFlat then "" else "derived-source-tree";
            sourceNarSri = if srcIsFlat then "" else (targetPackage.src.outputHash or "");
            sourceArchive = if srcIsFlat then targetPackage.src else derivedSource;
            sourceUrl = resolveSourceUrl targetPackage.src;
            sourceSri = if srcIsFlat then resolveSourceSri targetPackage.src else derivedSourceHash;
            archiveName = baseNameOf (sourceArchive.name or "source-archive");
            sourceCommands = ''
              mkdir -p target-source
              cp ${sourceArchive} target-source/${archiveName}
            '';
            runtimeTools = with pkgs; [
              bash
              coreutils
              curl
              dejavu_fonts
              diffutils # cmp verifies the owned clipboard fixture before probing.
              fontconfig
              gnugrep
              imagemagick
              jq
              mesa
              mesa-demos
              nodejs_24 # Prove the installed CLI's Node-only launcher path.
              screenCurrent # mux outer/probe contexts (30069, #38274): GNU Screen 5.0.3 inside this image.
              tmuxCurrent # Same tmux release in both visual image families (30069).
              herdrCurrent # mux probe context (#38759): herdr 0.9.5, pinned release binary.
              zellij # mux probe context (#38759): Zellij from the pinned nixpkgs.
              iproute2 # ss -xn: pairs an attached herdr client's socket with its server (#38759); herdr lists no clients.
              util-linux # script records the owned PTY separately from JSON output.
              xclip
              xdotool
              xdpyinfo
              xkeyboard_config
              xorg-server
              xwd
              xprop
              dbus
              scrot
              noto-fonts-color-emoji # Visible only via TERMINFO_EMOJI_FONTCONFIG on text.wide.emoji-flags alone (#34529 Piece 86 B).
              xtermCurrent # The owned focus helper (#33305) runs as a second X client; every image needs it, not only the xterm one.
            ] ++ [ pkgs.jetbrains-mono pkgs.harfbuzz.dev ];
          in
          if system != "x86_64-linux" then
            throw "${targetId}-visual-${preset}-image is supported only on x86_64-linux"
          else
            pkgs.dockerTools.buildLayeredImage {
              name = "terminfo-${targetId}-probe";
              contents =
                runtimeTools
                ++ [
                  targetPackage
                  safeBun
                  runner
                ];
              extraCommands = ''
                mkdir -p -m 1777 tmp
                mkdir -p -m 0755 home/runner
              '' + sourceCommands + extraCommands;
              config = {
                User = "10001:10001";
                WorkingDir = "/home/runner";
                Entrypoint = [
                  "${pkgs.bash}/bin/bash"
                  "${runner}/linux-container-run.sh"
                  "--inside"
                ];
                Labels = {
                  "org.hallohuman.terminfo.managed" = "1";
                  "org.hallohuman.terminfo.bundle-path-sha256" = builtins.hashString "sha256" runnerDir;
                  "org.hallohuman.terminfo.${targetId}.preset" = preset;
                  "org.hallohuman.terminfo.${targetId}.version" = targetPackage.version;
                  "org.hallohuman.terminfo.${targetId}.source-url" = sourceUrl;
                  "org.hallohuman.terminfo.${targetId}.source-sri" = sourceSri;
                  "org.hallohuman.terminfo.${targetId}.source-kind" = sourceKind;
                  "org.hallohuman.terminfo.${targetId}.source-nar-sri" = sourceNarSri;
                  "org.hallohuman.terminfo.${targetId}.source-revision" = if srcIsFlat then "" else sourceRevision;
                };
                Env = [
                  "PATH=${pkgs.lib.makeBinPath (runtimeTools ++ [ targetPackage safeBun ])}"
                  "TERMINFO_TARGET_ID=${targetId}"
                  "TERMINFO_TARGET_PRESET=${preset}"
                  "TERMINFO_TARGET_BINARY=${targetPackage}/bin/${binaryName}"
                  "TERMINFO_TARGET_VERSION=${targetPackage.version}"
                  "TERMINFO_TARGET_SOURCE_URL=${sourceUrl}"
                  "TERMINFO_TARGET_SOURCE_SRI=${sourceSri}"
                  "TERMINFO_TARGET_SOURCE_ARCHIVE=/target-source/${archiveName}"
                  "TERMINFO_TARGET_SOURCE_KIND=${sourceKind}"
                  "TERMINFO_TARGET_SOURCE_NAR_SRI=${sourceNarSri}"
                  "TERMINFO_TARGET_SOURCE_REVISION=${if srcIsFlat then "" else sourceRevision}"
                  "TERMINFO_RUNNER=${runner}/index.js"
                  "HOME=/home/runner"
                  "FONTCONFIG_FILE=${frameFontconfig}"
                  "TERMINFO_EMOJI_FONTCONFIG=${frameFontconfigWithEmoji}"
                  "TERMINFO_EMOJI_FONT_VERSION=${pkgs.noto-fonts-color-emoji.version}"
                  "LIBGL_DRIVERS_PATH=${pkgs.mesa}/lib/dri"
                  # mesa first so the existing GLX path keeps resolving exactly as it does today;
                  # libglvnd only supplies the libEGL.so.1 dispatcher mesa does not carry.
                  "LD_LIBRARY_PATH=${pkgs.mesa}/lib:${pkgs.libglvnd}/lib"
                  "__GLX_VENDOR_LIBRARY_NAME=mesa"
                  # libglvnd's libEGL.so.1 is a dispatcher: it finds mesa's EGL implementation
                  # through this vendor directory, and a container has no /run/opengl-driver.
                  # Measured 2026-10-07 (27892): libglvnd on the path ALONE opens no window;
                  # with this directory too, wezterm opens exactly one owned window.
                  "__EGL_VENDOR_LIBRARY_DIRS=${pkgs.mesa}/share/glvnd/egl_vendor.d"
                  "LIBGL_ALWAYS_SOFTWARE=1"
                  "GALLIUM_DRIVER=llvmpipe"
                  "XKB_CONFIG_ROOT=${pkgs.xkeyboard_config}/share/X11/xkb"
                  "LP_NUM_THREADS=2"
                ] ++ extraEnv;
              };
            };
      in
      {
        packages."kitty-visual-baseline-image" = mkKittyVisualImage "baseline" pkgs.kitty kittyBaselineArchive kittyBaselineArchiveUrl kittyBaselineArchiveHash "kitty-v0.46.2-source.tar.gz";
        # The pinned upstream Kitty binary for headless collection: KITTY_BINARY=<out>/bin/kitty (#42791 re-measure).
        packages."kitty-official" = kittyOfficial;
        packages."kitty-visual-current-image" = mkKittyVisualImage "current" kittyOfficial kittyOfficial.src kittyCurrentArchiveUrl kittyCurrentArchiveHash "kitty-0.51.1-x86_64.txz";
        packages."xterm-visual-default-image" = mkVisualImage {
          targetId = "xterm";
          preset = "default";
          targetPackage = xtermCurrent;
          binaryName = "xterm";
          extraEnv = [
            "TERMINFO_XTERM_CONFIGURE_FLAGS=${builtins.toJSON (xtermCurrent.configureFlags or [ ])}"
          ];
        };
        packages."xterm-visual-trace-image" = mkVisualImage {
          targetId = "xterm";
          preset = "trace";
          targetPackage = xtermTrace;
          binaryName = "xterm";
          extraEnv = [
            "TERMINFO_XTERM_CONFIGURE_FLAGS=${builtins.toJSON (xtermTrace.configureFlags or [ ])}"
            "TERMINFO_XTERM_TRACE_BUILD=1"
          ];
        };
        packages."ghostty-osc-parser" = ghosttyOscParser;
        packages."ghostty-visual-default-image" = mkVisualImage {
          targetId = "ghostty";
          preset = "default";
          targetPackage = pkgs.ghostty;
          binaryName = "ghostty";
          # ghostty's src is a recursive tree (fetchFromGitHub tag archive), so mkVisualImage derives
          # a flat tar of it. Recipe, pinned beside the hash (@cto 2026-10-06, 27892):
          #   LC_ALL=C tar --sort=name --format=gnu --mtime=@0 --owner=0 --group=0 --numeric-owner \
          #     -cf $out -C ${pkgs.ghostty.src} .
          # A tar bump that changes the bytes fails the fixed-output build loud and names this line.
          derivedSourceHash = ghosttyDerivedSourceHash;
          extraEnv = [ "GHOSTTY_RESOURCES_DIR=${pkgs.ghostty}/share/ghostty" ] ++ colorSchemePortalEnv;
        };
        packages."wezterm-visual-default-image" = mkVisualImage {
          targetId = "wezterm";
          preset = "default";
          targetPackage = pkgs.wezterm;
          binaryName = "wezterm";
          # WezTerm's Git source includes submodules. Use the same deterministic source tar as Ghostty (27892).
          #   LC_ALL=C tar --sort=name --format=gnu --mtime=@0 --owner=0 --group=0 --numeric-owner \
          #     -cf $out -C ${pkgs.wezterm.src} .
          derivedSourceHash = "sha256-BVkOm7IvFMelzppGppuDrMy4K++BKKtiyFAMGooTd2o=";
          extraEnv = [ "WEZTERM_CONFIG_FILE=/dev/null" ];
        };
        packages."alacritty-visual-default-image" = mkVisualImage {
          targetId = "alacritty";
          preset = "default";
          targetPackage = pkgs.alacritty;
          binaryName = "alacritty";
          # alacritty's src is a recursive tree (fetchFromGitHub tag archive); derived tar, same recipe
          # @cto 2026-10-06 (27892):
          #   LC_ALL=C tar --sort=name --format=gnu --mtime=@0 --owner=0 --group=0 --numeric-owner \
          #     -cf $out -C ${pkgs.alacritty.src} .
          derivedSourceHash = "sha256-vfn7ZLqknQkZjkbCJ7dcu7TTPUqJIJQ8TNamE7rKKjM=";
        };
      }
    );
}
