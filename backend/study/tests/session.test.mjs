// Mirrors tests/test_study.py. Run with: node --test tests/session.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { GOAL_HOLD_S, TIME_LIMIT_S, StudySession } from "../session.js";

function twoTasks() {
  const events = [];
  const tasks = [
    { molecule: "caffeine", text: "First", goal: null },
    { molecule: "aspirin", text: "Second", goal: null },
  ];
  const study = new StudySession(tasks, { onEvent: (name, detail) => events.push([name, detail]) });
  return { events, study };
}

test("goal held ends the task", () => {
  const { events, study } = twoTasks();
  study.startTask(0);
  assert.equal(study.update(true, 1), "");                       // reached, not held yet
  assert.ok(study.goalMet && study.taskText().includes("hold it there"));
  assert.equal(study.update(true, 1 + GOAL_HOLD_S), "done");
  assert.ok(!study.running && study.taskText().includes("Well done"));
  assert.deepEqual(events.slice(-2), [["task_start", "1"], ["task_end", "1"]]);
});

test("passing through the goal does not count", () => {
  const { study } = twoTasks();
  study.startTask(0);
  study.update(true, 1);
  study.update(false, 1.5);                                      // moved past it
  assert.equal(study.update(true, 1.6 + GOAL_HOLD_S / 2), "");
  assert.ok(study.running);
});

test("time limit", () => {
  const { events, study } = twoTasks();
  study.startTask(0);
  assert.equal(study.update(false, TIME_LIMIT_S), "timeout");
  assert.ok(study.taskText().includes("Time is up"));
  assert.deepEqual(events.at(-1), ["task_timeout", "1"]);
});

test("custom hold and limit come from study.json", () => {
  const study = new StudySession([{ text: "A" }], { goalHoldS: 2, timeLimitS: 5 });
  study.startTask(0);
  study.update(true, 1);
  assert.equal(study.update(true, 2.5), "");
  assert.equal(study.update(true, 3), "done");
  study.startTask(10);
  assert.equal(study.startTask(10), null);
  const late = new StudySession([{ text: "A" }], { timeLimitS: 5 });
  late.startTask(0);
  assert.equal(late.update(false, 5), "timeout");
});

test("skip, false trigger and finish", () => {
  const { events, study } = twoTasks();
  study.skipTask(0);                                             // nothing running: ignored
  study.startTask(0);
  study.falseTrigger();
  study.skipTask(5);
  assert.equal(study.startTask(10).text, "Second");
  study.startTask(20);                                           // T while running skips it
  assert.equal(study.startTask(30), null);                       // no task 3
  assert.ok(study.finished && study.taskText().includes("Thank you"));
  assert.ok(study.statusText("P01", "gesture").includes("all tasks done"));
  assert.deepEqual(events, [
    ["task_start", "1"], ["false_trigger", "1"], ["task_abandoned", "1"],
    ["task_start", "2"], ["task_abandoned", "2"],
  ]);
});

test("results record each task", () => {
  const { study } = twoTasks();
  study.startTask(0);
  study.update(true, 4);
  study.update(true, 4 + GOAL_HOLD_S);                           // done after 5 s
  study.falseTrigger();                                          // F just after the task ended still counts for it
  study.startTask(10);
  study.startTask(12);                                           // T while running skips task 2 after 2 s
  assert.deepEqual(study.results, [
    { task: 1, outcome: "done", seconds: 4 + GOAL_HOLD_S, falseTriggers: 1 },
    { task: 2, outcome: "skipped", seconds: 2, falseTriggers: 0 },
  ]);
});

test("status text tells the experimenter what is next", () => {
  const { study } = twoTasks();
  assert.equal(study.statusText("P01", "gesture"), "P01 · gesture · press T to start task 1");
  assert.ok(study.taskText().includes("Get ready"));
  assert.equal(study.current, null);
  study.startTask(0);
  assert.ok(study.statusText("P01", "gesture").includes("task 1 of 2 running, Space to skip"));
  assert.equal(study.taskText(), "Task 1 of 2\nFirst");
  study.skipTask(1);
  assert.ok(study.statusText("P01", "gesture").includes("task 1 done, T for next"));
  assert.ok(study.taskText().startsWith("Skipped."));
});

test("update after the task ended does nothing", () => {
  const { study } = twoTasks();
  assert.equal(study.update(true, 0), "");
  study.startTask(0);
  study.skipTask(1);
  assert.equal(study.update(true, 100), "");
  assert.equal(study.results.length, 1);
});
