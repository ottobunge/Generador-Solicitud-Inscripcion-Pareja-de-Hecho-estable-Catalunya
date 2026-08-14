{
  description = "JUS007CERT web filler - Certificado pareja de hecho (Registre de parelles estables de Catalunya)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        devShells.default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_22
          ];
          shellHook = ''
            echo "JUS007CERT web filler dev shell"
            echo "  npm ci          # install locked dependencies"
            echo "  npm run dev     # start dev server"
            echo "  npm run check   # type-check TypeScript and Svelte"
            echo "  npm run test:pdf -- /path/to/fresh-form.pdf"
          '';
        };
      });
}
