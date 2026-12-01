//go:build linux

package collect

import (
	"testing"

	"github.com/ebitengine/purego"
)

// Exercise the same dynamic loader and typed function binding used by NVML,
// even on CI hosts without an NVIDIA driver.
func TestDynamicBinding(t *testing.T) {
	lib, err := purego.Dlopen("libc.so.6", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		t.Fatal(err)
	}
	defer purego.Dlclose(lib)
	strlen, err := bind[func(string) uintptr](lib, "strlen")
	if err != nil {
		t.Fatal(err)
	}
	if got := strlen("CardScope"); got != 9 {
		t.Fatalf("C string binding returned %d", got)
	}
	if _, err := bind[func() int32](lib, "cardscope_missing_symbol"); err == nil {
		t.Fatal("missing symbol must return an error instead of panicking")
	}
}

func TestDriverRecoveryActions(t *testing.T) {
	actions := []string{"", "reset_required", "reboot_required", "drain_p2p", "drain_reset", "recover_imex", "bus_reset", "system_reboot", "recovery_required"}
	for value, want := range actions {
		n := nvml{getFields: func(device uintptr, count int32, field *nvmlFieldValue) int32 {
			if device != 9 || count != 1 || field.FieldID != 230 {
				t.Fatal("wrong field request")
			}
			field.ValueType, field.Value = 1, uint64(value)
			return 0
		}}
		if got := n.recoveryAction(9); got != want {
			t.Errorf("action %d: got %q, want %q", value, got, want)
		}
	}
	for _, sample := range []struct{ rc, result, kind int32 }{{3, 0, 1}, {0, 3, 1}, {0, 0, 0}} {
		n := nvml{getFields: func(_ uintptr, _ int32, field *nvmlFieldValue) int32 {
			field.Result, field.ValueType, field.Value = sample.result, sample.kind, 1
			return sample.rc
		}}
		if n.recoveryAction(9) != "" {
			t.Fatal("invalid or unsupported field reported a reset")
		}
	}
}
