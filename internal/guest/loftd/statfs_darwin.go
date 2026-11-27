package loftd

import "golang.org/x/sys/unix"

type StatfsDisk struct{ Path string }

func (d StatfsDisk) Usage() (uint64, uint64, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(d.Path, &st); err != nil {
		return 0, 0, err
	}
	bs := uint64(st.Bsize)
	return (st.Blocks - st.Bfree) * bs, st.Blocks * bs, nil
}
