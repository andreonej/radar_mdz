export class SoundAlertPlayer {
  private context: AudioContext | null = null;
  async play(): Promise<void> {
    if (typeof window === 'undefined' || !window.AudioContext) return;
    this.context ??= new window.AudioContext();
    if (this.context.state === 'suspended') await this.context.resume();
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    oscillator.type = 'sine'; oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, this.context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, this.context.currentTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, this.context.currentTime + 0.45);
    oscillator.connect(gain); gain.connect(this.context.destination);
    oscillator.start(); oscillator.stop(this.context.currentTime + 0.46);
  }
  async dispose(): Promise<void> { await this.context?.close(); this.context = null; }
}
