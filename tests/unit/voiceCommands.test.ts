import { describe, expect, it } from 'vitest';
import { parseVoiceCommand } from '../../src/lib/voiceCommands';

describe('Phase 7: parseVoiceCommand', () => {
  it('recognizes read_next, list_today, mark_taken, snooze, and call_caregiver intents', () => {
    expect(parseVoiceCommand('What medicine do I take now?')).toBe('read_next');
    expect(parseVoiceCommand('Repeat the instructions')).toBe('read_next');
    expect(parseVoiceCommand('What medicines are scheduled today?')).toBe('list_today');
    expect(parseVoiceCommand('Mark my morning tablet as taken')).toBe('mark_taken');
    expect(parseVoiceCommand('Snooze this reminder')).toBe('snooze');
    expect(parseVoiceCommand('Call my caregiver')).toBe('call_caregiver');
    expect(parseVoiceCommand('Stop alarm')).toBe('stop_alarm');
    expect(parseVoiceCommand('Silence')).toBe('stop_alarm');
    expect(parseVoiceCommand('Yes please', { awaitingConfirmation: true })).toBe('confirm_yes');
    expect(parseVoiceCommand('No cancel', { awaitingConfirmation: true })).toBe('confirm_no');
    expect(parseVoiceCommand('Which medicine is due?')).toBe('read_next');
    expect(parseVoiceCommand('I had my tablet')).toBe('mark_taken');
    expect(parseVoiceCommand('hello world')).toBe('unknown');
  });
});
