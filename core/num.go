package core

import "math/bits"

// This file holds the integer arithmetic the core uses instead of floating
// point (.agents/rules/02-simulation-core.md §2, prototype-spec §5.1.1).

// rng is the core's own random number generator: SplitMix64. Each system
// that draws random numbers owns one stream, derived from the run seed and a
// fixed stream id, so that a change in how often one system draws does not
// shift the numbers another system sees.
type rng struct {
	state uint64
}

// Stream ids. Never renumber them: recorded replays depend on them.
const (
	streamPlacement  uint64 = 1 // guild position and nest angles
	streamSpawn      uint64 = 2 // spawn split, swarm, detour, kind, single ticks
	streamEscalation uint64 = 3 // which escalation a destroyed nest triggers
	streamMidBoss    uint64 = 4 // mid-boss directions and kinds
	streamBoss       uint64 = 5 // the boss's direction
)

func newStream(seed, stream uint64) rng {
	r := rng{state: seed}
	// Mix the stream id in through two outputs so that neighbouring seeds and
	// stream ids give unrelated states.
	r.state ^= splitmix(stream * 0xD1B54A32D192ED03)
	r.next()
	return r
}

func splitmix(x uint64) uint64 {
	x += 0x9E3779B97F4A7C15
	x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9
	x = (x ^ (x >> 27)) * 0x94D049BB133111EB
	return x ^ (x >> 31)
}

func (r *rng) next() uint64 {
	r.state += 0x9E3779B97F4A7C15
	x := r.state
	x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9
	x = (x ^ (x >> 27)) * 0x94D049BB133111EB
	return x ^ (x >> 31)
}

// intn returns a number in [0, n) for n > 0. It uses the high half of a
// 128-bit product; the bias is below 2^-32 for the small n the core uses.
func (r *rng) intn(n int32) int32 {
	hi, _ := bits.Mul64(r.next(), uint64(n))
	return int32(hi)
}

// percent reports true with probability p/100.
func (r *rng) percent(p int32) bool {
	return r.intn(100) < p
}

// isqrt returns the integer square root of x (rounded down) for x >= 0.
func isqrt(x int64) int64 {
	if x <= 0 {
		return 0
	}
	// Start above the root and descend with Newton's method on integers.
	r := int64(1) << ((bits.Len64(uint64(x)) + 1) / 2)
	for {
		nr := (r + x/r) / 2
		if nr >= r {
			return r
		}
		r = nr
	}
}

// compoundCap bounds the multipliers of compound, so that a multiplier
// times any price or stat the core uses stays far inside int64.
const compoundCap = 1_000_000_000_000

// compound returns the per-mille multipliers 1000, 1000×(100+p)/100, ...
// for 0..n steps, each step rounded down (prototype-spec §5.1.1), and
// stopping at compoundCap.
func compound(p int64, n int) []int64 {
	m := make([]int64, n+1)
	m[0] = 1000
	for i := 1; i <= n; i++ {
		m[i] = min(m[i-1]*(100+p)/100, compoundCap)
	}
	return m
}

// angle helpers: a direction is a whole degree in 0..359.

func normDeg(d int32) int32 {
	d %= 360
	if d < 0 {
		d += 360
	}
	return d
}

func cosDeg(d int32) int64 { return int64(cosTable[normDeg(d)]) }
func sinDeg(d int32) int64 { return int64(cosTable[normDeg(d-90)]) }

// polar returns origin + r in direction d, each coordinate rounded toward
// zero.
func polar(origin Vec, r int64, d int32) Vec {
	return Vec{
		X: origin.X + int32(r*cosDeg(d)/10000),
		Y: origin.Y + int32(r*sinDeg(d)/10000),
	}
}

// angleDiff is the smaller angle between two directions, 0..180.
func angleDiff(a, b int32) int32 {
	d := normDeg(a - b)
	if d > 180 {
		d = 360 - d
	}
	return d
}

func dist2(a, b Vec) int64 {
	dx := int64(a.X) - int64(b.X)
	dy := int64(a.Y) - int64(b.Y)
	return dx*dx + dy*dy
}

// dist is the distance rounded down (prototype-spec §5.1.1).
func dist(a, b Vec) int64 { return isqrt(dist2(a, b)) }

// nearer reports whether a point at squared distance d2 is nearer, in
// rounded-down distance, than the best so far at bestD (any point is nearer
// when there is no best yet), and returns its distance. It takes the square
// root only when the point can win.
func nearer(d2 int64, have bool, bestD int64) (int64, bool) {
	if have && d2 >= (bestD+1)*(bestD+1) {
		return 0, false // its distance is at least bestD+1
	}
	d := isqrt(d2)
	return d, !have || d < bestD
}

// within reports dist(a, b) <= r without a square root: the rounded-down
// root is at most r exactly when the squared distance is below (r+1)².
func within(a, b Vec, r int64) bool { return dist2(a, b) < (r+1)*(r+1) }

// stepToward moves from p toward target by at most speed. It returns the new
// position and whether it reached the target (prototype-spec §5.1.1).
func stepToward(p, target Vec, speed int64) (Vec, bool) {
	dx := int64(target.X) - int64(p.X)
	dy := int64(target.Y) - int64(p.Y)
	d := isqrt(dx*dx + dy*dy)
	if d <= speed {
		return target, true
	}
	return Vec{X: p.X + int32(dx*speed/d), Y: p.Y + int32(dy*speed/d)}, false
}
