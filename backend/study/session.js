// Study session: tasks, automatic ending, and experimenter markers.
// Port of handson/study.py StudySession without the logger: the page passes onEvent to record
// task_start / task_end / task_timeout / task_abandoned / false_trigger itself.
// Times are in seconds; callers pass performance.now() / 1000.

export const GOAL_HOLD_S = 1.0;   // the goal must stay met this long, so passing through it by chance does not count
export const TIME_LIMIT_S = 90.0; // a task not done by then ends as "timeout"

export class StudySession {
  /**
   * tasks: [{molecule, text, goal}] as in study.json.
   * onEvent(name, detail): optional, called with the event name and the 1-based task number as a string.
   */
  constructor(tasks, { goalHoldS = GOAL_HOLD_S, timeLimitS = TIME_LIMIT_S, onEvent = null } = {}) {
    this.tasks = tasks;
    this.goalHoldS = goalHoldS;
    this.timeLimitS = timeLimitS;
    this.onEvent = onEvent;
    this.task = 0;          // 1-based index of the current/last task, 0 before the first
    this.running = false;
    this.outcome = "";      // "done", "timeout" or "skipped" for the last finished task
    this._finished = [];    // [task, outcome, seconds]
    this._started = 0;
    this._metSince = null;
    this._falseTriggers = new Map();
  }

  get current() {
    return this.task > 0 && this.task <= this.tasks.length ? this.tasks[this.task - 1] : null;
  }

  get finished() {
    return this.task >= this.tasks.length && !this.running;
  }

  get goalMet() {
    return this._metSince !== null;
  }

  /** Finished tasks so far. False triggers are counted at read time, since the experimenter
   * may press F just after a task has ended. */
  get results() {
    return this._finished.map(([task, outcome, seconds]) => ({
      task, outcome, seconds, falseTriggers: this._falseTriggers.get(task) ?? 0,
    }));
  }

  _emit(name) {
    if (this.onEvent) this.onEvent(name, String(this.task));
  }

  /** Start the next task and return it, or null when all tasks are done. A running task is skipped first. */
  startTask(now) {
    if (this.running) this.skipTask(now);
    if (this.task >= this.tasks.length) return null;
    this.task += 1;
    this.running = true;
    this._started = now;
    this._metSince = null;
    this._emit("task_start");
    return this.current;
  }

  /** Called every frame with whether the goal is met. Returns "done", "timeout" or "". */
  update(goalMet, now) {
    if (!this.running) return "";
    if (!goalMet) this._metSince = null;
    else if (this._metSince === null) this._metSince = now;
    if (this._metSince !== null && now - this._metSince >= this.goalHoldS) return this._finish("task_end", "done", now);
    if (now - this._started >= this.timeLimitS) return this._finish("task_timeout", "timeout", now);
    return "";
  }

  skipTask(now) {
    if (this.running) this._finish("task_abandoned", "skipped", now);
  }

  _finish(event, outcome, now) {
    this.running = false;
    this._metSince = null;
    this.outcome = outcome;
    this._finished.push([this.task, outcome, now - this._started]);
    this._emit(event);
    return outcome;
  }

  falseTrigger() {
    this._falseTriggers.set(this.task, (this._falseTriggers.get(this.task) ?? 0) + 1);
    this._emit("false_trigger");
  }

  /** Experimenter's line: who, which condition, what to press next. */
  statusText(participant, condition) {
    const total = this.tasks.length;
    let state;
    if (this.task === 0) state = "press T to start task 1";
    else if (this.running) state = `task ${this.task} of ${total} running, Space to skip`;
    else if (this.finished) state = "all tasks done";
    else state = `task ${this.task} done, T for next`;
    return `${participant} · ${condition} · ${state}`;
  }

  /** What the participant reads. */
  taskText() {
    if (this.task === 0) return "Get ready. Your first task will appear here.";
    if (this.running) {
      const hold = this.goalMet ? "\n✓ Goal reached, hold it there..." : "";
      return `Task ${this.task} of ${this.tasks.length}\n${this.current.text}${hold}`;
    }
    if (this.finished) return "All tasks done. Thank you!";
    const result = { done: "Well done!", timeout: "Time is up.", skipped: "Skipped." }[this.outcome] ?? "";
    return `${result} Wait for the next task.`;
  }
}
