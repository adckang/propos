import { planPreparation, preparationOnLifecycle } from '../domain/preStayPreparationWindow.js';
import { PreStayDeviceController } from './preStayDeviceController.js';

/**
 * 입실 준비의 상태봇 쪽(STA.6) — 이 예약을 준비할지·멈출지 정한다. 규칙은 preStayPreparationWindow.js.
 * 기기는 기기봇(DEV.5) PreStayDeviceController 가 움직인다. 둘은 준비 구간(예약 키·숙소·입실 시각)과
 * 멈추는 이유·도착 시각으로만 주고받는다(봇 지도 BND-02, PREP-07). 상태봇은 기기를 켜고 끄지 않는다.
 * Pi 워처가 이 이름으로 만들고 부른다 — tick·onLifecycleEvent·snapshot·restore·shutdown. 준비 기록(snapshot)은 기기봇이 가진다.
 */
export class PreStayOptimizationController {
  constructor(deps) {
    this.deps = deps;
    this.device = new PreStayDeviceController(deps);
    this.serial = Promise.resolve();
  }
  snapshot() { return this.device.snapshot(); }
  restore(state) { this.device.restore(state); }
  tick(input) {
    const pending = this.serial.then(() => this._tick(input));
    this.serial = pending.catch(() => {});
    return pending;
  }
  async _tick({ config, roomState, now = Date.now(), arrivalPending = false }) {
    const device = this.device;
    device.begin(now);
    if (!await device.settle()) return;
    const plan = planPreparation({ config, roomState, arrivalPending, now }, device.preparation());
    if (plan.stopReason && !await device.stop(plan.stopReason)) return;
    if (plan.action === 'continue') await device.advance(config, now);
    else if (plan.action === 'open') await device.start(plan.window, config, now);
  }
  async onLifecycleEvent(type, { config, now = Date.now() }) {
    // Called inside the watcher's serialized cycle, never during a parallel tick.
    const device = this.device;
    device.begin(now);
    const decision = preparationOnLifecycle(type, config, device.preparation());
    if (!decision) return;
    if (decision.action === 'arrived') { device.markArrived(now); return; }
    if (decision.stopReason) await device.stop(decision.stopReason);
    if (decision.action === 'skip') await device.recordSkipped(decision.window, decision.reason, config, now);
  }
  shutdown() {
    const pending = this.serial.then(() => this.device.shutdown());
    this.serial = pending.catch(() => {});
    return pending;
  }
}
