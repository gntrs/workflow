// loaded into the app under test with NODE_OPTIONS=--import, so its clock reads BENCH_CLOCK_AT (an iso time)
// from the moment it starts, and then runs on at the normal pace. used by the checks that need a date the
// real clock does not give them, like the end of february. new Date() and Date.now() move,
// everything else about Date stays the real one.

const at = Date.parse(process.env.BENCH_CLOCK_AT || '');
if (Number.isFinite(at)) {
  const Real = Date;
  const offset = at - Real.now();
  class BenchDate extends Real {
    constructor(...args) {
      if (args.length === 0) super(Real.now() + offset);
      else super(...args);
    }
    static now() { return Real.now() + offset; }
  }
  globalThis.Date = BenchDate;
}
