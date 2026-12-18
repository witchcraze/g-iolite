package core_test

import (
	"bufio"
	"go/build"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// TestCoreImportsOnlyStandardLibrary enforces the module boundary of
// .agents/rules/02-simulation-core.md §1: non-test code under core/ may
// import only the Go standard library and other packages under core/.
// Every non-test .go file is parsed, whatever its build constraints, so files
// for js/wasm are checked on any platform (and files tagged "ignore" are
// checked too).
func TestCoreImportsOnlyStandardLibrary(t *testing.T) {
	goroot := findGOROOT(t)
	corePath := readModulePath(t, filepath.Join("..", "go.mod")) + "/core"

	checked := 0
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name := d.Name()
		if d.Type()&fs.ModeSymlink != 0 {
			// WalkDir does not follow links, so code behind one would go unchecked.
			t.Errorf("core/%s is a symbolic link; keep core code in plain files and directories", filepath.ToSlash(path))
			return nil
		}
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
			if !allowedCoreImport(imp, corePath, ".", goroot) {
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
	goroot := findGOROOT(t)
	const corePath = "github.com/witchcraze/g-iolite/core"

	coreDir := t.TempDir()
	for _, dir := range []string{"state", "state/inner", "othermod", "_x", "testdata/y", ".hidden"} {
		if err := os.MkdirAll(filepath.Join(coreDir, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(coreDir, "othermod", "go.mod"), []byte("module "+corePath+"/othermod\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(coreDir, "file"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	symlinks := os.Symlink(filepath.Join(coreDir, "state"), filepath.Join(coreDir, "linked")) == nil

	tests := []struct {
		path string
		want bool
	}{
		{"fmt", true},
		{"math/bits", true},
		{"slices", true},
		{corePath, true},
		{corePath + "/state", true},
		{corePath + "/state/inner", true},
		{corePath + "/missing", false},
		{corePath + "/file", false},
		{corePath + "/othermod", false},
		{corePath + "/state/../othermod", false},
		{corePath + "/_x", false},
		{corePath + "/testdata/y", false},
		{corePath + "/.hidden", false},
		{corePath + "x", false},
		{"github.com/witchcraze/g-iolite/bots", false},
		{"golang.org/x/exp/constraints", false},
		{"example.com/lib", false},
		{"C", false},
		{"notastandardpackage", false},
		{"vendor/golang.org/x/crypto/cryptobyte", false},
		{"cmd/internal/obj", false},
	}
	if symlinks {
		tests = append(tests, struct {
			path string
			want bool
		}{corePath + "/linked", false})
	}
	for _, tt := range tests {
		if got := allowedCoreImport(tt.path, corePath, coreDir, goroot); got != tt.want {
			t.Errorf("allowedCoreImport(%q) = %v, want %v", tt.path, got, tt.want)
		}
	}
}

func TestReadModulePath(t *testing.T) {
	tests := []struct{ goMod, want string }{
		{"module github.com/witchcraze/g-iolite\n\ngo 1.27\n", "github.com/witchcraze/g-iolite"},
		{"// comment\nmodule github.com/witchcraze/g-iolite // game\n", "github.com/witchcraze/g-iolite"},
		{"module \"github.com/witchcraze/g-iolite\"\n", "github.com/witchcraze/g-iolite"},
	}
	for _, tt := range tests {
		p := filepath.Join(t.TempDir(), "go.mod")
		if err := os.WriteFile(p, []byte(tt.goMod), 0o644); err != nil {
			t.Fatal(err)
		}
		if got := readModulePath(t, p); got != tt.want {
			t.Errorf("readModulePath(%q) = %q, want %q", tt.goMod, got, tt.want)
		}
	}
}

// allowedCoreImport reports whether non-test core code may import path.
// coreDir is the directory that holds the package corePath.
func allowedCoreImport(path, corePath, coreDir, goroot string) bool {
	if path == corePath {
		return true
	}
	if rest, ok := strings.CutPrefix(path, corePath+"/"); ok {
		return isCoreSubpackage(coreDir, rest)
	}
	return isStandardPackage(path, goroot)
}

// isCoreSubpackage reports whether rest names a directory inside coreDir that
// belongs to this module: every element is a plain directory (not a symbolic
// link) without its own go.mod, and none is one of the directories that
// TestCoreImportsOnlyStandardLibrary skips. A path under core/ that another
// module or a replace directive provides is therefore rejected.
func isCoreSubpackage(coreDir, rest string) bool {
	dir := coreDir
	for _, elem := range strings.Split(rest, "/") {
		// Directories the walk above skips would hold unchecked code.
		if elem == "" || elem == "testdata" || strings.HasPrefix(elem, ".") || strings.HasPrefix(elem, "_") {
			return false
		}
		dir = filepath.Join(dir, elem)
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() {
			return false
		}
		if _, err := os.Lstat(filepath.Join(dir, "go.mod")); err == nil {
			return false
		}
	}
	return true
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

// findGOROOT returns the root of the Go installation. build.Default.GOROOT
// is empty when the test binary is built with -trimpath, so it falls back to
// the GOROOT variable and then to "go env GOROOT".
func findGOROOT(t *testing.T) string {
	t.Helper()
	if goroot := build.Default.GOROOT; goroot != "" {
		return goroot
	}
	if goroot := os.Getenv("GOROOT"); goroot != "" {
		return goroot
	}
	out, err := exec.Command("go", "env", "GOROOT").Output()
	if goroot := strings.TrimSpace(string(out)); err == nil && goroot != "" {
		return goroot
	}
	t.Fatalf("cannot find GOROOT (go env GOROOT: %v)", err)
	return ""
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
		rest, ok := strings.CutPrefix(strings.TrimSpace(s.Text()), "module ")
		if !ok {
			continue
		}
		if i := strings.Index(rest, "//"); i >= 0 {
			rest = rest[:i]
		}
		return strings.Trim(strings.TrimSpace(rest), `"`)
	}
	if err := s.Err(); err != nil {
		t.Fatal(err)
	}
	t.Fatalf("no module line in %s", goMod)
	return ""
}
