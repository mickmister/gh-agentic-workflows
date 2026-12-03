{
  description = "Scoped workflow telemetry source qualification tools";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41";
  outputs = { nixpkgs, ... }: let
    system = "x86_64-linux";
    pkgs = import nixpkgs { inherit system; };
  in { devShells.${system}.default = pkgs.mkShell { packages = [ pkgs.nodejs_22 ]; }; };
}
