package bots

import "math/bits"

// rng is a bot's own random number generator: SplitMix64, seeded from the
// bot seed only (rule 02 §2 "Bots"). It is the same algorithm as the
// core's, written here so that bots need nothing unexported from the core.
type rng struct {
	state uint64
}

func newRNG(seed uint64) rng {
	r := rng{state: seed}
	r.next()
	return r
}

func (r *rng) next() uint64 {
	r.state += 0x9E3779B97F4A7C15
	x := r.state
	x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9
	x = (x ^ (x >> 27)) * 0x94D049BB133111EB
	return x ^ (x >> 31)
}

// intn returns a number in [0, n) for n > 0.
func (r *rng) intn(n int32) int32 {
	hi, _ := bits.Mul64(r.next(), uint64(n))
	return int32(hi)
}
