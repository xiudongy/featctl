export const DEMO_TASKS = Object.freeze([
  Object.freeze({ id: "tickets", defaultDone: true }),
  Object.freeze({ id: "map", defaultDone: false }),
  Object.freeze({ id: "booking", defaultDone: true }),
  Object.freeze({ id: "bag", defaultDone: false }),
]);

export const DEMO_PHASES = Object.freeze([
  "request",
  "design",
  "commitA",
  "checkA",
  "commitB",
  "checkB",
]);

export const PHASE_META = Object.freeze([
  Object.freeze({
    key: "request",
    stepNumber: 1,
    totalSteps: 6,
    commit: null,
    verdict: null,
    interactiveTasks: true,
    hasFilter: false,
    hasViews: false,
    canReturnToDesign: false,
    visualState: "active",
  }),
  Object.freeze({
    key: "design",
    stepNumber: 2,
    totalSteps: 6,
    commit: null,
    verdict: null,
    interactiveTasks: true,
    hasFilter: true,
    hasViews: true,
    canReturnToDesign: false,
    visualState: "active",
  }),
  Object.freeze({
    key: "commitA",
    stepNumber: 3,
    totalSteps: 6,
    commit: "A",
    verdict: null,
    interactiveTasks: true,
    hasFilter: true,
    hasViews: false,
    canReturnToDesign: true,
    visualState: "active",
  }),
  Object.freeze({
    key: "checkA",
    stepNumber: 4,
    totalSteps: 6,
    commit: "A",
    verdict: "request_changes",
    interactiveTasks: false,
    hasFilter: true,
    hasViews: false,
    canReturnToDesign: true,
    visualState: "reject",
  }),
  Object.freeze({
    key: "commitB",
    stepNumber: 5,
    totalSteps: 6,
    commit: "B",
    verdict: null,
    interactiveTasks: true,
    hasFilter: true,
    hasViews: false,
    canReturnToDesign: true,
    visualState: "active",
  }),
  Object.freeze({
    key: "checkB",
    stepNumber: 6,
    totalSteps: 6,
    commit: "B",
    verdict: "approve",
    interactiveTasks: false,
    hasFilter: true,
    hasViews: false,
    canReturnToDesign: true,
    visualState: "pass",
  }),
]);

const SEED_TASKS = Object.freeze(DEMO_TASKS.map((task) => task.defaultDone));
const SERIALIZED_RE = /^1\.([0-5])\.([01]{4})\.([01])\.([bp])\.([01])\.([01])$/;

function cloneState(state) {
  return {
    phase: state.phase,
    tasks: [...state.tasks],
    filter: state.filter,
    view: state.view,
    designTried: state.designTried,
    commit: state.commit,
    verdict: state.verdict,
    staleBug: state.staleBug,
  };
}

export function createInitialState() {
  return {
    phase: 0,
    tasks: [...SEED_TASKS],
    filter: false,
    view: "preview",
    designTried: false,
    commit: null,
    verdict: null,
    staleBug: false,
  };
}

export function remainingCount(state) {
  let remaining = 0;
  for (const done of state.tasks) {
    if (!done) remaining += 1;
  }
  return remaining;
}

export function displayedCount(state) {
  return state.staleBug ? 1 : remainingCount(state);
}

export function isFilterVisible(state) {
  return state.phase >= 1 && !(state.phase === 1 && state.view === "before");
}

export function isFilterActive(state) {
  return isFilterVisible(state) && state.filter;
}

export function visibleTaskIds(state) {
  const filterOn = isFilterActive(state);
  const ids = [];
  for (let i = 0; i < state.tasks.length; i += 1) {
    if (!filterOn || !state.tasks[i]) ids.push(i);
  }
  return ids;
}

export function probeCommit(commitId) {
  if (commitId !== "A" && commitId !== "B") {
    throw new RangeError(`Unknown commit: ${String(commitId)}`);
  }

  let sample = reduceDemo(createInitialState(), { type: "commit", target: commitId });
  const initialVisible = visibleTaskIds(sample);
  const filtered =
    initialVisible.length === 2 && initialVisible[0] === 1 && initialVisible[1] === 3;

  for (const taskId of initialVisible) {
    sample = reduceDemo(sample, { type: "toggleTask", taskId });
  }
  const cleared = visibleTaskIds(sample).length === 0 && displayedCount(sample) === 0;

  sample = reduceDemo(sample, { type: "toggleFilter" });
  const restored = visibleTaskIds(sample).length === 4 && sample.tasks.every(Boolean);

  const passed = filtered && cleared && restored;
  sample = reduceDemo(sample, { type: "toggleFilter" });

  return {
    phase: passed ? 5 : 3,
    tasks: [...sample.tasks],
    filter: sample.filter,
    view: "preview",
    designTried: true,
    commit: commitId,
    verdict: passed ? "approve" : "request_changes",
    staleBug: !passed,
  };
}

export function reduceDemo(state, action) {
  if (!action || typeof action.type !== "string") {
    return cloneState(state);
  }

  const meta = PHASE_META[state.phase];

  switch (action.type) {
    case "reset":
      return createInitialState();

    case "setView": {
      if (state.phase !== 1) return cloneState(state);
      if (action.view !== "before" && action.view !== "preview") return cloneState(state);
      return {
        ...cloneState(state),
        view: action.view,
      };
    }

    case "toggleFilter": {
      if (!isFilterVisible(state)) return cloneState(state);
      return {
        ...cloneState(state),
        filter: !state.filter,
        designTried: state.phase === 1 ? true : state.designTried,
      };
    }

    case "toggleTask": {
      const { taskId } = action;
      if (
        !meta.interactiveTasks ||
        !Number.isInteger(taskId) ||
        taskId < 0 ||
        taskId >= DEMO_TASKS.length
      ) {
        return cloneState(state);
      }
      const nextTasks = [...state.tasks];
      nextTasks[taskId] = !nextTasks[taskId];
      let remaining = 0;
      for (const done of nextTasks) {
        if (!done) remaining += 1;
      }
      return {
        ...cloneState(state),
        tasks: nextTasks,
        staleBug: state.phase === 2 && state.filter && remaining === 0,
      };
    }

    case "returnToDesign": {
      if (!meta.canReturnToDesign) return cloneState(state);
      return {
        phase: 1,
        tasks: [...SEED_TASKS],
        filter: false,
        view: "preview",
        designTried: false,
        commit: null,
        verdict: null,
        staleBug: false,
      };
    }

    case "commit": {
      if (action.target !== "A" && action.target !== "B") return cloneState(state);
      return {
        phase: action.target === "A" ? 2 : 4,
        tasks: [...SEED_TASKS],
        filter: true,
        view: "preview",
        designTried: true,
        commit: action.target,
        verdict: null,
        staleBug: false,
      };
    }

    case "advance": {
      switch (state.phase) {
        case 0:
          return {
            phase: 1,
            tasks: [...state.tasks],
            filter: false,
            view: "preview",
            designTried: false,
            commit: null,
            verdict: null,
            staleBug: false,
          };
        case 1:
          if (state.view === "before" || !state.designTried) {
            return {
              ...cloneState(state),
              view: "preview",
              designTried: true,
              filter: true,
            };
          }
          return reduceDemo(state, { type: "commit", target: "A" });
        case 2:
          return probeCommit("A");
        case 3:
          return reduceDemo(state, { type: "commit", target: "B" });
        case 4:
          return probeCommit("B");
        case 5:
          return createInitialState();
        default:
          return createInitialState();
      }
    }

    default:
      return cloneState(state);
  }
}

export function deriveDemoView(state) {
  const meta = PHASE_META[state.phase];
  const showFilter = isFilterVisible(state);
  const filterChecked = isFilterActive(state);
  const visibleIds = visibleTaskIds(state);
  const remaining = remainingCount(state);
  const count = displayedCount(state);

  let explainVariant = "default";
  if (state.phase === 1 && state.view === "before") {
    explainVariant = "before";
  } else if (state.phase === 2 && state.staleBug) {
    explainVariant = "caught";
  } else if ((state.phase === 3 || state.phase === 5) && !state.filter) {
    explainVariant = "unfiltered";
  }

  const ctaVariant =
    state.phase === 1 && (state.view === "before" || !state.designTried) ? "tryFilter" : "default";

  let noteVariant = "default";
  if (state.phase === 1 && state.view === "before") {
    noteVariant = "before";
  } else if (state.phase === 1 && !state.designTried) {
    noteVariant = "tryFilter";
  } else if (state.phase === 2 && state.staleBug) {
    noteVariant = "caught";
  }

  return {
    phase: state.phase,
    phaseKey: meta.key,
    stepLabel: `${String(meta.stepNumber).padStart(2, "0")} / ${String(meta.totalSteps).padStart(2, "0")}`,
    progressLit: meta.stepNumber,
    visualState: meta.visualState,
    showViews: meta.hasViews,
    showFilter,
    filterChecked,
    canReturnToDesign: meta.canReturnToDesign,
    interactiveTasks: meta.interactiveTasks,
    visibleIds,
    remaining,
    count,
    isEmpty: visibleIds.length === 0,
    explainVariant,
    ctaVariant,
    noteVariant,
    ctaIcon: state.phase === 5 ? "again" : "arrow",
  };
}

export function serializeState(state) {
  const bits = state.tasks.map((done) => (done ? "1" : "0")).join("");
  const filterBit = state.filter ? "1" : "0";
  const viewChar = state.view === "before" ? "b" : "p";
  const triedBit = state.designTried ? "1" : "0";
  const staleBit = state.staleBug ? "1" : "0";
  return `1.${state.phase}.${bits}.${filterBit}.${viewChar}.${triedBit}.${staleBit}`;
}

export function deserializeState(raw) {
  if (typeof raw !== "string") return null;
  const match = SERIALIZED_RE.exec(raw);
  if (!match) return null;

  const phase = Number(match[1]);
  const rawTasks = [...match[2]].map((ch) => ch === "1");
  const rawFilter = match[3] === "1";
  const rawView = match[4] === "b" ? "before" : "preview";
  const rawTried = match[5] === "1";
  const rawStale = match[6] === "1";

  const meta = PHASE_META[phase];
  const tasks = meta.interactiveTasks ? rawTasks : DEMO_TASKS.map(() => true);
  const remaining = tasks.filter((done) => !done).length;
  const staleBug = phase === 3 ? true : phase === 2 ? rawStale && remaining === 0 : false;

  return {
    phase,
    tasks,
    filter: phase === 0 ? false : rawFilter,
    view: phase === 1 ? rawView : "preview",
    designTried: phase === 0 ? false : phase >= 2 ? true : rawTried,
    commit: meta.commit,
    verdict: meta.verdict,
    staleBug,
  };
}
