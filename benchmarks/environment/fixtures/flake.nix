{
  description = "Portable runner readiness benchmark fixtures, not application qualification";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41";
  outputs = { nixpkgs, ... }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; config = { allowUnfree = true; android_sdk.accept_license = true; }; };
      android = pkgs.androidenv.composeAndroidPackages {
        platformVersions = [ "35" ];
        buildToolsVersions = [ "35.0.0" ];
        includeEmulator = false;
        includeNDK = false;
      };
    in {
      packages.${system} = {
        check = pkgs.buildEnv { name = "runner-check"; paths = [ pkgs.nodejs_22 pkgs.ast-grep ]; };
        browser = pkgs.buildEnv { name = "runner-browser"; paths = [ pkgs.chromium ]; };
        docker = pkgs.buildEnv { name = "runner-docker-client"; paths = [ (pkgs.docker_29.override { clientOnly = true; }) pkgs.docker-compose ]; };
        android = pkgs.buildEnv { name = "runner-android-api35"; paths = [ pkgs.jdk17 android.androidsdk ]; };
      };
    };
}
