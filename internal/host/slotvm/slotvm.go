package slotvm

import (
	"fmt"
	"path/filepath"
	"strings"

	"loftbox/internal/shared/addr"
)

const SlirpMAC = "02:00:00:00:00:01"

func Args(s addr.Slot, slotsDir string) ([]string, error) {
	if err := s.Valid(); err != nil {
		return nil, err
	}
	if err := addr.CheckTAPName(s.TAPName()); err != nil {
		return nil, err
	}
	dir := filepath.Join(slotsDir, fmt.Sprint(int(s)))
	if strings.ContainsAny(dir, " ,=\t\n") {
		return nil, fmt.Errorf("slot directory %q cannot be passed to QEMU", dir)
	}
	return []string{
		"-drive", "id=loftstate,format=raw,if=none,aio=io_uring,discard=unmap,file=" + filepath.Join(dir, "state.img"),
		"-device", "virtio-blk-pci,drive=loftstate,serial=loft-state",
		"-fsdev", "local,id=loftconfig,security_model=none,readonly=on,path=" + filepath.Join(dir, "config"),
		"-device", "virtio-9p-pci,fsdev=loftconfig,mount_tag=loft-config",
		"-netdev", fmt.Sprintf("user,id=slirp,restrict=on,hostfwd=tcp:%s-%s:%d", s.HostFwd(), addr.GuestSlirp, addr.LoftdPort),
		"-device", "virtio-net-pci,netdev=slirp,mac=" + SlirpMAC + ",romfile=",
		"-netdev", "tap,id=loft,ifname=" + s.TAPName() + ",script=no,downscript=no,vnet_hdr=on",
		"-device", "virtio-net-pci,netdev=loft,mac=" + s.MAC() + ",romfile=",
	}, nil
}
