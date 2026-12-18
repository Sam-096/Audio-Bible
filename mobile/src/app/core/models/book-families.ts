/**
 * The canon in eight families, each with a line colour (CSS var --sl-fam-<id>) like a transit map,
 * so a listener can find Psalms or John by colour before reading the name.
 */
export type FamilyId =
  'law' | 'history' | 'poetry' | 'prophets' | 'gospels' | 'acts' | 'letters' | 'revelation';

export interface BookFamily {
  id: FamilyId;
  te: string;
  en: string;
}

export const FAMILIES: readonly BookFamily[] = [
  { id: 'law', te: 'ధర్మశాస్త్రము', en: 'Law' },
  { id: 'history', te: 'చరిత్ర గ్రంథములు', en: 'History' },
  { id: 'poetry', te: 'కావ్య గ్రంథములు', en: 'Poetry & Wisdom' },
  { id: 'prophets', te: 'ప్రవక్తలు', en: 'Prophets' },
  { id: 'gospels', te: 'సువార్తలు', en: 'Gospels' },
  { id: 'acts', te: 'అపొస్తలుల కార్యములు', en: 'Acts' },
  { id: 'letters', te: 'పత్రికలు', en: 'Letters' },
  { id: 'revelation', te: 'ప్రకటన', en: 'Revelation' },
];

const CODES: Record<FamilyId, string> = {
  law: 'GEN EXO LEV NUM DEU',
  history: 'JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST',
  poetry: 'JOB PSA PRO ECC SNG',
  prophets: 'ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL',
  gospels: 'MAT MRK LUK JHN',
  acts: 'ACT',
  letters: 'ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD',
  revelation: 'REV',
};

const BY_CODE = new Map<string, FamilyId>(
  (Object.entries(CODES) as [FamilyId, string][]).flatMap(([id, codes]) =>
    codes.split(' ').map((c) => [c, id] as const),
  ),
);

/** Family of a USFM book code; unknown codes fall back by testament. */
export function familyOf(code: string, testament: 'OT' | 'NT'): FamilyId {
  return BY_CODE.get(code.toUpperCase()) ?? (testament === 'NT' ? 'letters' : 'history');
}
