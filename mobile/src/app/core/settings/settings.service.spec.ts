import { TestBed } from '@angular/core/testing';

import { FONT_SCALE_MAX, FONT_SCALE_MIN, SettingsService } from './settings.service';

describe('SettingsService', () => {
  let settings: SettingsService;

  beforeEach(() => {
    settings = TestBed.inject(SettingsService);
  });

  it('cycles playback speed 1.0 -> 1.25 -> 0.75 -> 1.0', () => {
    expect(settings.speed()).toBe(1);
    expect(settings.cycleSpeed()).toBe(1.25);
    expect(settings.cycleSpeed()).toBe(0.75);
    expect(settings.cycleSpeed()).toBe(1);
  });

  it('clamps the Telugu font scale', () => {
    settings.setFontScale(10);
    expect(settings.fontScale()).toBe(FONT_SCALE_MAX);
    settings.setFontScale(0);
    expect(settings.fontScale()).toBe(FONT_SCALE_MIN);
  });

  it('prefers a runtime API override and strips trailing slashes', () => {
    settings.apiBaseUrlOverride.set('http://192.168.1.50:8000//');
    expect(settings.apiBaseUrl()).toBe('http://192.168.1.50:8000');
    settings.apiBaseUrlOverride.set('');
    expect(settings.apiBaseUrl()).toBe('http://localhost:8000');
  });

  it('applies the dark palette class to <html>', () => {
    settings.theme.set('dark');
    TestBed.tick();
    expect(document.documentElement.classList.contains('ion-palette-dark')).toBe(true);
    settings.theme.set('light');
    TestBed.tick();
    expect(document.documentElement.classList.contains('ion-palette-dark')).toBe(false);
  });
});
