---
name: test-product
description: Test the running Live Incident Response product blind and triage what comes back. Use after any change to the product, when asked whether it works, or when a tester run reports problems.
---

# Test the product

1. Do not look at `bugs/`, `GET /api/bugs` or `git diff`. You are judging behaviour, not the change.
2. Make sure a throwaway stack is running (`tester/README.md`). Never test against one with real incidents.
3. `cd tester && npm run test:product`. Exit code 0 healthy, 1 problems, 2 inconclusive.
4. For each problem read `out/<time>/results.json`: `expected`, `observed`, `truth`, `leadingUp`. Look at the
   screenshots of everyone, not only the person it is about.
5. Decide which it is, and say why:
   - **Product.** Repeat with the same `--seed`. State the smallest list of steps that shows it.
   - **Tester.** The screen is right and the check is wrong. Fix the check's meaning; never widen a tolerance or
     delete a check to make a run pass.
   - **Machine.** `machine stalls waited out` is high, or the witness (`User.online`) failed. Free memory and repeat.
6. After a fix, run the failing seed, then a fresh seed. Then `npm run selftest`.
7. Adding a check: name the requirement or §6 moment, the truth it is compared with, and how long it may take
   to become true. If the only truth is the product's own claim, it is not a check.
8. Adding a bug: something a user could meet, behind `bug('id')`, one line in `bugs/catalog.mjs`. Then
   `node bugs/matrix.mjs --only id --clean 1`.
