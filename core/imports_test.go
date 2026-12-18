package core_test

import (
	"bufio"
	"fmt"
	"go/build"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// TestCoreImports enforces the module boundary of
// .agents/rules/02-simulation-core.md: non-test code under core/ may import
// only the Go standard library and other packages under core/ (§1), and none
// of the standard packages that §2 "Forbidden standard packages" lists.
// Every non-test .go file is parsed, whatever its build constraints, so files
// for js/wasm are checked on any platform (and files tagged "ignore" are
// checked too).
func TestCoreImports(t *testing.T) {
	goroot := findGOROOT(t)
	corePath := readModulePath(t, filepath.Join("..", "go.mod")) + "/core"

	problems, checked, err := checkCoreImports(".", corePath, goroot)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range problems {
		t.Error(p)
	}
	if checked == 0 {
		t.Fatal("no non-test Go files found under core/")
	}
}

// TestCheckCoreImports runs the check on a temporary directory that stands
// in for core/.
func TestCheckCoreImports(t *testing.T) {
	goroot := findGOROOT(t)
	const corePath = "github.com/witchcraze/g-iolite/core"

	coreDir := t.TempDir()
	files := map[string]string{
		"ok.go":            "package core\n\nimport (\n\t\"math/bits\"\n\t\"slices\"\n\n\t\"" + corePath + "/state\"\n)\n",
		"clock.go":         "package core\n\nimport \"time\"\n",
		"clock_test.go":    "package core\n\nimport \"time\"\n",
		"lib.go":           "package core\n\nimport \"example.com/lib\"\n",
		"state/state.go":   "package state\n\nimport _ \"os/exec\"\n",
		"state/wasm.go":    "//go:build js && wasm\n\npackage state\n\nimport \"syscall/js\"\n",
		"state/doc.go":     "package state\n",
		"testdata/x.go":    "package x\n\nimport \"os\"\n",
		"_skip/x.go":       "package x\n\nimport \"os\"\n",
		".hidden/x.go":     "package x\n\nimport \"os\"\n",
		"notes.txt":        "import \"os\"\n",
		"state/sub/sub.go": "package sub\n\nimport (\n\t\"sort\"\n\t\"sync/atomic\"\n)\n",
	}
	for name, src := range files {
		p := filepath.Join(coreDir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	problems, checked, err := checkCoreImports(coreDir, corePath, goroot)
	if err != nil {
		t.Fatal(err)
	}
	if checked != 7 {
		t.Errorf("checked %d files, want 7", checked)
	}
	want := []string{
		`core/clock.go imports "time", which rule 02 §2 forbids in the simulation core`,
		`core/lib.go imports "example.com/lib", which is outside the standard library and core/`,
		`core/state/state.go imports "os/exec", which rule 02 §2 forbids in the simulation core`,
		`core/state/sub/sub.go imports "sync/atomic", which rule 02 §2 forbids in the simulation core`,
		`core/state/wasm.go imports "syscall/js", which rule 02 §2 forbids in the simulation core`,
	}
	if !slices.Equal(problems, want) {
		t.Errorf("problems:\n%s\nwant:\n%s", strings.Join(problems, "\n"), strings.Join(want, "\n"))
	}
}

func TestCheckCoreImportsRejectsSymlink(t *testing.T) {
	goroot := findGOROOT(t)
	coreDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(coreDir, "doc.go"), []byte("package core\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(coreDir, "linked")); err != nil {
		t.Skipf("cannot create a symbolic link: %v", err)
	}
	problems, _, err := checkCoreImports(coreDir, "github.com/witchcraze/g-iolite/core", goroot)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"core/linked is a symbolic link; keep core code in plain files and directories"}
	if !slices.Equal(problems, want) {
		t.Errorf("problems = %q, want %q", problems, want)
	}
}

func TestForbiddenCoreImport(t *testing.T) {
	goroot := findGOROOT(t)
	// Every entry must name a real standard package, so a typo in the list
	// cannot silently allow the package it meant.
	for _, p := range forbiddenCorePackages {
		if !isStandardPackage(p, goroot) {
			t.Errorf("forbiddenCorePackages lists %q, which is not a standard package", p)
		}
	}

	tests := []struct {
		path string
		want bool
	}{
		// Every package on the rule 02 §2 list.
		{"time", true},
		{"math/rand", true},
		{"math/rand/v2", true},
		{"crypto/rand", true},
		{"hash/maphash", true},
		{"os", true},
		{"io/ioutil", true},
		{"syscall", true},
		{"runtime", true},
		{"log", true},
		{"net", true},
		{"database/sql", true},
		{"sync", true},
		// Packages under them.
		{"time/tzdata", true},
		{"os/exec", true},
		{"os/signal", true},
		{"syscall/js", true},
		{"runtime/debug", true},
		{"log/slog", true},
		{"net/http", true},
		{"net/netip", true},
		{"database/sql/driver", true},
		{"sync/atomic", true},
		// Allowed standard packages, including ones that share a prefix
		// with a forbidden package but are not under it.
		{"math/bits", false},
		{"math", false},
		{"slices", false},
		{"sort", false},
		{"strconv", false},
		{"io", false},
		{"io/fs", false},
		{"crypto/sha256", false},
		{"hash/fnv", false},
		{"fmt", false},
		{"errors", false},
		{"encoding/binary", false},
	}
	for _, tt := range tests {
		if got := forbiddenCoreImport(tt.path); got != tt.want {
			t.Errorf("forbiddenCoreImport(%q) = %v, want %v", tt.path, got, tt.want)
		}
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

// forbiddenCorePackages is the list in .agents/rules/02-simulation-core.md
// §2 "Forbidden standard packages". Non-test core code must not import these
// packages or any package under them. Keep it in step with the rule.
var forbiddenCorePackages = []string{
	// wall clock and timers
	"time",
	// unseeded or global random
	"math/rand", "math/rand/v2", "crypto/rand", "hash/maphash",
	// process environment, files, and logging
	"os", "io/ioutil", "syscall", "runtime", "log",
	// network and storage
	"net", "database/sql",
	// concurrency
	"sync",
}

// forbiddenCoreImport reports whether path is one of forbiddenCorePackages or
// a package under one of them.
func forbiddenCoreImport(path string) bool {
	for _, p := range forbiddenCorePackages {
		if path == p || strings.HasPrefix(path, p+"/") {
			return true
		}
	}
	return false
}

// checkCoreImports walks coreDir, the directory of the package corePath, and
// returns one message for each import that non-test code there may not make,
// and for each symbolic link. Messages name files as core/<path relative to
// coreDir>, sorted by file. checked counts the files parsed.
func checkCoreImports(coreDir, corePath, goroot string) (problems []string, checked int, err error) {
	err = filepath.WalkDir(coreDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(coreDir, path)
		if err != nil {
			return err
		}
		shown := "core/" + filepath.ToSlash(rel)
		name := d.Name()
		if d.Type()&fs.ModeSymlink != 0 {
			// WalkDir does not follow links, so code behind one would go unchecked.
			problems = append(problems, shown+" is a symbolic link; keep core code in plain files and directories")
			return nil
		}
		if d.IsDir() {
			// The go command ignores these directories.
			if path != coreDir && (name == "testdata" || strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_")) {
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
			switch {
			case forbiddenCoreImport(imp):
				problems = append(problems, fmt.Sprintf("%s imports %q, which rule 02 §2 forbids in the simulation core", shown, imp))
			case !allowedCoreImport(imp, corePath, coreDir, goroot):
				problems = append(problems, fmt.Sprintf("%s imports %q, which is outside the standard library and core/", shown, imp))
			}
		}
		return nil
	})
	return problems, checked, err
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
// checkCoreImports skips. A path under core/ that another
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
