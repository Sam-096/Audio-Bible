import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { Book } from '../../../core/models/api.models';
import { BibleRepository } from './bible.repository';

const book = (code: string, position: number, available: number[], count = 50): Book => ({
  code,
  position,
  testament: position <= 39 ? 'OT' : 'NT',
  name_te: code,
  name_en: code,
  chapter_count: count,
  available_chapters: available,
});

describe('BibleRepository.nextAvailable', () => {
  let repo: BibleRepository;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    repo = TestBed.inject(BibleRepository);
    repo.books.set([book('PSA', 19, [23, 24], 150), book('PRO', 20, []), book('JHN', 43, [1], 21)]);
  });

  it('finds the next chapter with text in the same book', () => {
    expect(repo.nextAvailable('PSA', 23)).toEqual({ book: 'PSA', chapter: 24 });
  });

  it('skips books without text', () => {
    expect(repo.nextAvailable('PSA', 24)).toEqual({ book: 'JHN', chapter: 1 });
  });

  it('returns null at the end', () => {
    expect(repo.nextAvailable('JHN', 1)).toBeNull();
    expect(repo.nextAvailable('XYZ', 1)).toBeNull();
  });
});
