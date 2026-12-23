{
  description = "Development environment for @pretty-good/orm";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};

        # pnpm is a native binary published per platform as `@pnpm/exe.<platform>`.
        # nixpkgs carries only its own pnpm version, so this installs the published
        # binary of the version `packageManager` in package.json names.
        # To bump: change `version` here, in package.json and in mise.toml, then
        # replace each hash with the one `nix store prefetch-file <url>` prints.
        pnpmPlatforms = {
          aarch64-darwin = { name = "darwin-arm64"; hash = "sha256-9UrTZ9ikLa+dhIMOS9akXAlX4OMoekXaCMOguNBOx/c="; };
          x86_64-darwin = { name = "darwin-x64"; hash = "sha256-3kEPwxUxsbekQMjoDeHPdmPMMp/lMKUjJIIT8bL5bK8="; };
          x86_64-linux = { name = "linux-x64"; hash = "sha256-mxyV/EE2AMp1pR6+gzLXAZ3DVo/UGH9aXy30oVbvtlw="; };
          aarch64-linux = { name = "linux-arm64"; hash = "sha256-q1Nm6VLbwoETQhp8fd/bBMm7ZClYuPU+pVg4VEJr1I0="; };
        };
        pnpm = pkgs.stdenv.mkDerivation (finalAttrs: {
          pname = "pnpm";
          version = "12.3.4";
          src = pkgs.fetchurl (
            let platform = pnpmPlatforms.${system}; in {
              url = "https://registry.npmjs.org/@pnpm/exe.${platform.name}/-/exe.${platform.name}-${finalAttrs.version}.tgz";
              inherit (platform) hash;
            }
          );
          nativeBuildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.autoPatchelfHook ];
          buildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.stdenv.cc.cc.lib ];
          dontConfigure = true;
          dontBuild = true;
          dontStrip = true;
          installPhase = ''
            runHook preInstall
            install -Dm755 pnpm $out/bin/pnpm
            runHook postInstall
          '';
          meta.mainProgram = "pnpm";
        });
      in
      {
        devShells.default = pkgs.mkShell {
          packages = [
            pkgs.git
            pkgs.nodejs_26
            pnpm
          ];
        };
      }
    );
}
