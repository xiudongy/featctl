import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEMO_PHASES,
  DEMO_TASKS,
  PHASE_META,
  createInitialState,
  deriveDemoView,
  deserializeState,
  displayedCount,
  isFilterActive,
  isFilterVisible,
  probeCommit,
  reduceDemo,
  remainingCount,
  serializeState,
  visibleTaskIds,
} from "../src/demo.js";
import { VERSION } from "../src/facts.js";
import { LANGS } from "../src/langs.js";
import { SITE_DIR, buildSite } from "../scripts/build.mjs";
import { runChecks } from "../scripts/check.mjs";

function deepFreezeState(state) {
  Object.freeze(state.tasks);
  return Object.freeze(state);
}

test("domain constants are frozen and demo.js contains zero DOM references", () => {
  assert.equal(DEMO_TASKS.length, 4);
  assert.ok(Object.isFrozen(DEMO_TASKS));
  for (const task of DEMO_TASKS) {
    assert.ok(Object.isFrozen(task));
  }

  assert.deepEqual([...DEMO_PHASES], [
    "request",
    "design",
    "commitA",
    "checkA",
    "commitB",
    "checkB",
  ]);
  assert.ok(Object.isFrozen(DEMO_PHASES));
  assert.equal(PHASE_META.length, 6);
  assert.ok(Object.isFrozen(PHASE_META));
  for (const [index, meta] of PHASE_META.entries()) {
    assert.ok(Object.isFrozen(meta));
    assert.equal(meta.key, DEMO_PHASES[index]);
    assert.equal(meta.stepNumber, index + 1);
    assert.equal(meta.totalSteps, 6);
  }

  const demoSource = fs.readFileSync(path.join(SITE_DIR, "src", "demo.js"), "utf8");
  assert.equal(/\b(window|document|localStorage|sessionStorage|HTMLElement)\b/.test(demoSource), false);
});

test("all 16 task combinations match remainingCount, visibleTaskIds, and displayedCount across phases", () => {
  const scenarios = [
    { phase: 0, view: "preview", filter: false, staleBug: false, expectFilterActive: false },
    { phase: 0, view: "preview", filter: true, staleBug: false, expectFilterActive: false },
    { phase: 1, view: "before", filter: false, staleBug: false, expectFilterActive: false },
    { phase: 1, view: "before", filter: true, staleBug: false, expectFilterActive: false },
    { phase: 1, view: "preview", filter: false, staleBug: false, expectFilterActive: false },
    { phase: 1, view: "preview", filter: true, staleBug: false, expectFilterActive: true },
    { phase: 2, view: "preview", filter: false, staleBug: false, expectFilterActive: false },
    { phase: 2, view: "preview", filter: true, staleBug: false, expectFilterActive: true },
    { phase: 2, view: "preview", filter: true, staleBug: true, expectFilterActive: true },
    { phase: 4, view: "preview", filter: false, staleBug: false, expectFilterActive: false },
    { phase: 4, view: "preview", filter: true, staleBug: false, expectFilterActive: true },
  ];

  for (let mask = 0; mask < 16; mask += 1) {
    const tasks = [0, 1, 2, 3].map((bit) => Boolean((mask >> bit) & 1));
    const expectedOpenIds = [0, 1, 2, 3].filter((idx) => !tasks[idx]);
    const expectedRemaining = expectedOpenIds.length;

    for (const sc of scenarios) {
      const meta = PHASE_META[sc.phase];
      const state = {
        phase: sc.phase,
        tasks,
        filter: sc.filter,
        view: sc.view,
        designTried: sc.phase >= 2,
        commit: meta.commit,
        verdict: meta.verdict,
        staleBug: sc.staleBug,
      };

      assert.equal(remainingCount(state), expectedRemaining);
      assert.equal(isFilterActive(state), sc.expectFilterActive);
      assert.deepEqual(
        visibleTaskIds(state),
        sc.expectFilterActive ? expectedOpenIds : [0, 1, 2, 3]
      );
      assert.equal(displayedCount(state), sc.staleBug ? 1 : expectedRemaining);
    }
  }
});

test("full 6-step path reproduces design review, Commit A stale bug, Check A rejection, Commit B fix, Check B approval, and cycle reset", () => {
  let state = deepFreezeState(createInitialState());
  assert.equal(state.phase, 0);
  assert.deepEqual(state.tasks, [true, false, true, false]);
  assert.equal(isFilterVisible(state), false);
  assert.equal(displayedCount(state), 2);

  state = deepFreezeState(reduceDemo(state, { type: "toggleFilter" }));
  assert.equal(state.filter, false);

  state = deepFreezeState(reduceDemo(state, { type: "toggleTask", taskId: 1 }));
  assert.deepEqual(state.tasks, [true, true, true, false]);
  assert.equal(displayedCount(state), 1);

  state = deepFreezeState(reduceDemo(state, { type: "advance" }));
  assert.equal(state.phase, 1);
  assert.deepEqual(state.tasks, [true, true, true, false]);
  assert.equal(state.filter, false);
  assert.equal(state.view, "preview");
  assert.equal(state.designTried, false);

  state = deepFreezeState(reduceDemo(state, { type: "setView", view: "before" }));
  assert.equal(state.view, "before");
  assert.equal(isFilterVisible(state), false);
  assert.equal(deriveDemoView(state).explainVariant, "before");
  assert.equal(deriveDemoView(state).ctaVariant, "tryFilter");
  assert.equal(deriveDemoView(state).noteVariant, "before");

  state = deepFreezeState(reduceDemo(state, { type: "toggleFilter" }));
  assert.equal(state.filter, false);

  state = deepFreezeState(reduceDemo(state, { type: "advance" }));
  assert.equal(state.phase, 1);
  assert.equal(state.view, "preview");
  assert.equal(state.filter, true);
  assert.equal(state.designTried, true);
  assert.deepEqual(visibleTaskIds(state), [3]);
  assert.equal(deriveDemoView(state).ctaVariant, "default");

  state = deepFreezeState(reduceDemo(state, { type: "advance" }));
  assert.equal(state.phase, 2);
  assert.equal(state.commit, "A");
  assert.equal(state.verdict, null);
  assert.equal(state.filter, true);
  assert.deepEqual(state.tasks, [true, false, true, false]);
  assert.deepEqual(visibleTaskIds(state), [1, 3]);

  state = deepFreezeState(reduceDemo(state, { type: "toggleTask", taskId: 1 }));
  assert.equal(state.staleBug, false);
  assert.equal(displayedCount(state), 1);
  assert.deepEqual(visibleTaskIds(state), [3]);

  state = deepFreezeState(reduceDemo(state, { type: "toggleTask", taskId: 3 }));
  assert.equal(remainingCount(state), 0);
  assert.equal(state.staleBug, true);
  assert.equal(displayedCount(state), 1);
  assert.deepEqual(visibleTaskIds(state), []);
  assert.equal(deriveDemoView(state).explainVariant, "caught");
  assert.equal(deriveDemoView(state).noteVariant, "caught");

  state = deepFreezeState(reduceDemo(state, { type: "toggleFilter" }));
  assert.equal(state.filter, false);
  assert.equal(state.staleBug, true);
  assert.equal(displayedCount(state), 1);
  assert.deepEqual(visibleTaskIds(state), [0, 1, 2, 3]);

  state = deepFreezeState(reduceDemo(state, { type: "toggleTask", taskId: 1 }));
  assert.equal(state.staleBug, false);
  assert.equal(remainingCount(state), 1);
  assert.equal(displayedCount(state), 1);

  state = deepFreezeState(reduceDemo(state, { type: "toggleTask", taskId: 1 }));
  assert.equal(remainingCount(state), 0);
  assert.equal(state.staleBug, false);
  assert.equal(displayedCount(state), 0);

  state = deepFreezeState(reduceDemo(state, { type: "advance" }));
  assert.equal(state.phase, 3);
  assert.equal(state.commit, "A");
  assert.equal(state.verdict, "request_changes");
  assert.equal(state.staleBug, true);
  assert.equal(state.filter, true);
  assert.deepEqual(state.tasks, [true, true, true, true]);
  assert.deepEqual(visibleTaskIds(state), []);
  assert.equal(displayedCount(state), 1);
  assert.equal(deriveDemoView(state).visualState, "reject");

  state = deepFreezeState(reduceDemo(state, { type: "toggleFilter" }));
  assert.equal(state.filter, false);
  assert.deepEqual(visibleTaskIds(state), [0, 1, 2, 3]);
  assert.equal(displayedCount(state), 1);
  assert.equal(deriveDemoView(state).explainVariant, "unfiltered");

  for (let id = 0; id < 4; id += 1) {
    const unchanged = reduceDemo(state, { type: "toggleTask", taskId: id });
    assert.deepEqual(unchanged, state);
  }

  state = deepFreezeState(reduceDemo(state, { type: "advance" }));
  assert.equal(state.phase, 4);
  assert.equal(state.commit, "B");
  assert.equal(state.verdict, null);
  assert.equal(state.staleBug, false);
  assert.equal(state.filter, true);
  assert.deepEqual(state.tasks, [true, false, true, false]);
  assert.deepEqual(visibleTaskIds(state), [1, 3]);

  state = deepFreezeState(reduceDemo(state, { type: "toggleTask", taskId: 1 }));
  state = deepFreezeState(reduceDemo(state, { type: "toggleTask", taskId: 3 }));
  assert.equal(remainingCount(state), 0);
  assert.equal(state.staleBug, false);
  assert.equal(displayedCount(state), 0);
  assert.deepEqual(visibleTaskIds(state), []);

  state = deepFreezeState(reduceDemo(state, { type: "advance" }));
  assert.equal(state.phase, 5);
  assert.equal(state.commit, "B");
  assert.equal(state.verdict, "approve");
  assert.equal(state.staleBug, false);
  assert.equal(state.filter, true);
  assert.deepEqual(state.tasks, [true, true, true, true]);
  assert.deepEqual(visibleTaskIds(state), []);
  assert.equal(displayedCount(state), 0);
  assert.equal(deriveDemoView(state).visualState, "pass");
  assert.equal(deriveDemoView(state).ctaIcon, "again");

  state = deepFreezeState(reduceDemo(state, { type: "toggleFilter" }));
  assert.deepEqual(visibleTaskIds(state), [0, 1, 2, 3]);
  assert.equal(displayedCount(state), 0);
  assert.equal(deriveDemoView(state).explainVariant, "unfiltered");

  for (let id = 0; id < 4; id += 1) {
    const unchanged = reduceDemo(state, { type: "toggleTask", taskId: id });
    assert.deepEqual(unchanged, state);
  }

  state = deepFreezeState(reduceDemo(state, { type: "advance" }));
  assert.deepEqual(state, createInitialState());
});

test("A and B probes run on the identical canonical 4-task seed regardless of prior user mutations", () => {
  const expectedA = probeCommit("A");
  const expectedB = probeCommit("B");

  assert.equal(expectedA.phase, 3);
  assert.equal(expectedA.commit, "A");
  assert.equal(expectedA.verdict, "request_changes");
  assert.equal(expectedA.staleBug, true);
  assert.equal(displayedCount(expectedA), 1);

  assert.equal(expectedB.phase, 5);
  assert.equal(expectedB.commit, "B");
  assert.equal(expectedB.verdict, "approve");
  assert.equal(expectedB.staleBug, false);
  assert.equal(displayedCount(expectedB), 0);

  let mutatedA = reduceDemo(createInitialState(), { type: "commit", target: "A" });
  mutatedA = reduceDemo(mutatedA, { type: "toggleFilter" });
  mutatedA = reduceDemo(mutatedA, { type: "toggleTask", taskId: 0 });
  mutatedA = reduceDemo(mutatedA, { type: "toggleTask", taskId: 2 });
  assert.deepEqual(mutatedA.tasks, [false, false, false, false]);
  assert.deepEqual(reduceDemo(mutatedA, { type: "advance" }), expectedA);

  let mutatedB = reduceDemo(createInitialState(), { type: "commit", target: "B" });
  mutatedB = reduceDemo(mutatedB, { type: "toggleFilter" });
  mutatedB = reduceDemo(mutatedB, { type: "toggleTask", taskId: 0 });
  assert.deepEqual(reduceDemo(mutatedB, { type: "advance" }), expectedB);

  for (const bad of ["", "C", null, 1]) {
    assert.throws(() => probeCommit(bad), RangeError);
  }
});

test("reset works from every phase and returnToDesign clears commit, verdict, and staleBug from phases 2..5", () => {
  const initial = createInitialState();
  const phaseStates = [
    initial,
    reduceDemo(initial, { type: "advance" }),
    reduceDemo(initial, { type: "commit", target: "A" }),
    probeCommit("A"),
    reduceDemo(initial, { type: "commit", target: "B" }),
    probeCommit("B"),
  ];

  for (const [phase, state] of phaseStates.entries()) {
    assert.equal(state.phase, phase);
    assert.deepEqual(reduceDemo(state, { type: "reset" }), initial);

    const returned = reduceDemo(state, { type: "returnToDesign" });
    if (phase <= 1) {
      assert.deepEqual(returned, state);
    } else {
      assert.equal(returned.phase, 1);
      assert.deepEqual(returned.tasks, [true, false, true, false]);
      assert.equal(returned.filter, false);
      assert.equal(returned.view, "preview");
      assert.equal(returned.designTried, false);
      assert.equal(returned.commit, null);
      assert.equal(returned.verdict, null);
      assert.equal(returned.staleBug, false);
    }
  }
});

test("committing a new version explicitly clears prior request_changes and approve verdicts", () => {
  const rejected = probeCommit("A");
  assert.equal(rejected.verdict, "request_changes");
  const nextB = reduceDemo(rejected, { type: "commit", target: "B" });
  assert.equal(nextB.phase, 4);
  assert.equal(nextB.commit, "B");
  assert.equal(nextB.verdict, null);
  assert.equal(nextB.staleBug, false);
  assert.equal(nextB.filter, true);
  assert.deepEqual(nextB.tasks, [true, false, true, false]);

  const approved = probeCommit("B");
  assert.equal(approved.verdict, "approve");
  const backToA = reduceDemo(approved, { type: "commit", target: "A" });
  assert.equal(backToA.phase, 2);
  assert.equal(backToA.commit, "A");
  assert.equal(backToA.verdict, null);
  assert.equal(backToA.staleBug, false);
});

test("serializeState and deserializeState round-trip valid states and reject or normalize illegal payloads", () => {
  let caughtA = reduceDemo(createInitialState(), { type: "commit", target: "A" });
  caughtA = reduceDemo(caughtA, { type: "toggleTask", taskId: 1 });
  caughtA = reduceDemo(caughtA, { type: "toggleTask", taskId: 3 });

  let caughtAUnfiltered = reduceDemo(caughtA, { type: "toggleFilter" });
  let designBefore = reduceDemo(reduceDemo(createInitialState(), { type: "advance" }), {
    type: "setView",
    view: "before",
  });
  let checkAUnfiltered = reduceDemo(probeCommit("A"), { type: "toggleFilter" });
  let checkBUnfiltered = reduceDemo(probeCommit("B"), { type: "toggleFilter" });

  const validStates = [
    createInitialState(),
    designBefore,
    reduceDemo(createInitialState(), { type: "commit", target: "A" }),
    caughtA,
    caughtAUnfiltered,
    probeCommit("A"),
    checkAUnfiltered,
    reduceDemo(createInitialState(), { type: "commit", target: "B" }),
    probeCommit("B"),
    checkBUnfiltered,
  ];

  for (const state of validStates) {
    const raw = serializeState(state);
    assert.match(raw, /^1\.[0-5]\.[01]{4}\.[01]\.[bp]\.[01]\.[01]$/);
    assert.deepEqual(deserializeState(raw), state);
  }

  for (const invalid of [
    null,
    undefined,
    42,
    "",
    "2.0.1010.0.p.0.0",
    "1.6.1010.0.p.0.0",
    "1.-1.1010.0.p.0.0",
    "1.0.101.0.p.0.0",
    "1.0.10102.0.p.0.0",
    "1.1.1010.0.x.0.0",
    "1.0.1010.0.p.0.0.extra",
  ]) {
    assert.equal(deserializeState(invalid), null);
  }

  const normalizedPhase0 = deserializeState("1.0.1010.1.b.1.1");
  assert.deepEqual(normalizedPhase0, {
    phase: 0,
    tasks: [true, false, true, false],
    filter: false,
    view: "preview",
    designTried: false,
    commit: null,
    verdict: null,
    staleBug: false,
  });

  const normalizedPhase2NonZero = deserializeState("1.2.1010.1.b.0.1");
  assert.equal(normalizedPhase2NonZero.view, "preview");
  assert.equal(normalizedPhase2NonZero.designTried, true);
  assert.equal(normalizedPhase2NonZero.commit, "A");
  assert.equal(normalizedPhase2NonZero.verdict, null);
  assert.equal(normalizedPhase2NonZero.staleBug, false);

  const normalizedPhase3 = deserializeState("1.3.0000.0.b.0.0");
  assert.deepEqual(normalizedPhase3.tasks, [true, true, true, true]);
  assert.equal(normalizedPhase3.view, "preview");
  assert.equal(normalizedPhase3.commit, "A");
  assert.equal(normalizedPhase3.verdict, "request_changes");
  assert.equal(normalizedPhase3.staleBug, true);
  assert.equal(normalizedPhase3.filter, false);

  const normalizedPhase5 = deserializeState("1.5.0000.1.b.0.1");
  assert.deepEqual(normalizedPhase5.tasks, [true, true, true, true]);
  assert.equal(normalizedPhase5.view, "preview");
  assert.equal(normalizedPhase5.commit, "B");
  assert.equal(normalizedPhase5.verdict, "approve");
  assert.equal(normalizedPhase5.staleBug, false);
});

test("check.mjs enforces content and built HTML version parity against facts.VERSION", () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "featctl-version-check-"));
  try {
    const contentDir = path.join(workDir, "content");
    const distDir = path.join(workDir, "dist");
    fs.mkdirSync(contentDir, { recursive: true });

    const rawByCode = {};
    for (const lang of LANGS) {
      const raw = fs.readFileSync(path.join(SITE_DIR, "content", `${lang.code}.json`), "utf8");
      rawByCode[lang.code] = raw;
      fs.writeFileSync(path.join(contentDir, `${lang.code}.json`), raw, "utf8");
    }
    const enRaw = rawByCode.en;

    buildSite({ outDir: distDir, contentDir });
    assert.equal(runChecks({ distDir, contentDir }).ok, true);

    fs.writeFileSync(
      path.join(contentDir, "en.json"),
      enRaw.replace(`v${VERSION}`, "v0.9.0"),
      "utf8"
    );
    assert.throws(
      () => runChecks({ distDir, contentDir }),
      /mismatched version "v0\.9\.0"/
    );

    fs.writeFileSync(
      path.join(contentDir, "en.json"),
      enRaw.replace(`v${VERSION}`, "v0.6.0"),
      "utf8"
    );
    assert.throws(
      () => runChecks({ distDir, contentDir }),
      /mismatched version "v0\.6\.0"/
    );

    fs.writeFileSync(path.join(contentDir, "en.json"), enRaw, "utf8");
    const indexPath = path.join(distDir, "index.html");
    const cleanIndexHtml = fs.readFileSync(indexPath, "utf8");

    const driftedHtml = cleanIndexHtml.replace(`v${VERSION}`, "v0.9.0");
    fs.writeFileSync(indexPath, driftedHtml, "utf8");
    assert.throws(
      () => runChecks({ distDir, contentDir }),
      /index\.html: contains mismatched version "v0\.9\.0"/
    );

    const bareDriftedHtml = cleanIndexHtml.replace("</body>", "<p>0.7.0</p></body>");
    fs.writeFileSync(indexPath, bareDriftedHtml, "utf8");
    assert.throws(
      () => runChecks({ distDir, contentDir }),
      /index\.html: contains mismatched version "0\.7\.0"/
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
