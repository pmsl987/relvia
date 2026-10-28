//go:build windows

package system

import (
	"syscall"
	"unsafe"
)

type processMemoryCounter struct {
	cb                         uint32
	pageFaultCount             uint32
	peakWorkingSetSize         uintptr
	workingSetSize             uintptr
	quotaPeakPagedPoolUsage    uintptr
	quotaPagedPoolUsage        uintptr
	quotaPeakNonPagedPoolUsage uintptr
	quotaNonPagedPoolUsage     uintptr
	pagefileUsage              uintptr
	peakPagefileUsage          uintptr
}

// processRSS reports this process's resident set via psapi.
func processRSS() uint64 {
	psapi := syscall.NewLazyDLL("psapi.dll")
	current, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetCurrentProcess").Call()
	counters := processMemoryCounter{cb: uint32(unsafe.Sizeof(processMemoryCounter{}))}
	ret, _, _ := psapi.NewProc("GetProcessMemoryInfo").Call(
		current, uintptr(unsafe.Pointer(&counters)), uintptr(counters.cb),
	)
	if ret == 0 {
		return 0
	}
	return uint64(counters.workingSetSize)
}
