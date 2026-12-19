package bots

import (
	"math/bits"

	"github.com/witchcraze/g-iolite/core"
)

// Integer geometry for bots; no floating point (rule 02 §2 "Bots").

func dist2(a, b core.Vec) int64 {
	dx := int64(a.X) - int64(b.X)
	dy := int64(a.Y) - int64(b.Y)
	return dx*dx + dy*dy
}

// dist is the distance rounded down.
func dist(a, b core.Vec) int64 { return isqrt(dist2(a, b)) }

// within reports dist(a, b) <= r.
func within(a, b core.Vec, r int64) bool { return dist2(a, b) < (r+1)*(r+1) }

// isqrt returns the integer square root of x (rounded down) for x >= 0.
func isqrt(x int64) int64 {
	if x <= 0 {
		return 0
	}
	r := int64(1) << ((bits.Len64(uint64(x)) + 1) / 2)
	for {
		nr := (r + x/r) / 2
		if nr >= r {
			return r
		}
		r = nr
	}
}
