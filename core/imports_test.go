package core_test

import (
	"bufio"
	"go/build"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// TestCoreImportsOnlyStandardLibrary enforces the module boundary of
// .agents/rules/02-simulation-core.md §1: non-test code under core/ may
// import only the Go standard library and other packages under core/.
// Files are parsed directly, so files for every build target (js/wasm
// included) are checked, whatever the platform running the test.
func TestCoreImportsOnlyStandardLibrary(t *testing.T) {
	goroot := build.Default.GOROOT
	if goroot == "" {
		t.Fatal("cannot find GOROOT")
	}
	corePath := readModulePath(t, filepath.Join("..", "go.mod")) + "/core"

	checked := 0
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name := d.Name()
		if d.IsDir() {
			// The go command ignores these directories.
			if path != "." && (name == "testdata" || strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_")) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			return nil
		}
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		checked++
		for _, spec := range f.Imports {
			imp, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			if !allowedCoreImport(imp, corePath, goroot) {
				t.Errorf("core/%s imports %q, which is outside the standard library and core/", filepath.ToSlash(path), imp)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if checked == 0 {
		t.Fatal("no non-test Go files found under core/")
	}
}

func TestAllowedCoreImport(t *testing.T) {
	goroot := build.Default.GOROOT
	if goroot == "" {
		t.Fatal("cannot find GOROOT")
	}
	const corePath = "github.com/witchcraze/g-iolite/core"
	tests := []struct {
		path string
		want bool
	}{
		{"fmt", true},
		{"math/bits", true},
		{"slices", true},
		{corePath, true},
		{corePath + "/state", true},
		{corePath + "x", false},
		{"github.com/witchcraze/g-iolite/bots", false},
		{"golang.org/x/exp/constraints", false},
		{"example.com/lib", false},
		{"C", false},
		{"notastandardpackage", false},
		{"vendor/golang.org/x/crypto/cryptobyte", false},
		{"cmd/internal/obj", false},
	}
	for _, tt := range tests {
		if got := allowedCoreImport(tt.path, corePath, goroot); got != tt.want {
			t.Errorf("allowedCoreImport(%q) = %v, want %v", tt.path, got, tt.want)
		}
	}
}

// allowedCoreImport reports whether non-test core code may import path.
func allowedCoreImport(path, corePath, goroot string) bool {
	if path == corePath || strings.HasPrefix(path, corePath+"/") {
		return true
	}
	return isStandardPackage(path, goroot)
}

// isStandardPackage reports whether path names a package of the Go standard
// library installed in goroot. Standard import paths have no dot in their
// first element; "cmd" (the toolchain) and "vendor" are excluded.
func isStandardPackage(path, goroot string) bool {
	first, _, _ := strings.Cut(path, "/")
	if first == "" || strings.Contains(first, ".") || first == "cmd" || first == "vendor" {
		return false
	}
	info, err := os.Stat(filepath.Join(goroot, "src", filepath.FromSlash(path)))
	return err == nil && info.IsDir()
}

func readModulePath(t *testing.T, goMod string) string {
	t.Helper()
	f, err := os.Open(goMod)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	s := bufio.NewScanner(f)
	for s.Scan() {
		if rest, ok := strings.CutPrefix(strings.TrimSpace(s.Text()), "module "); ok {
			return strings.Trim(strings.TrimSpace(rest), `"`)
		}
	}
	if err := s.Err(); err != nil {
		t.Fatal(err)
	}
	t.Fatalf("no module line in %s", goMod)
	return ""
}
