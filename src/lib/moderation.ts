/**
 * Multilingual banned-word moderation for marketplace products.
 *
 * Covers crime, drugs, weapons, prostitution and contraband terminology across
 * major European languages (EN, PT, ES, FR, NL, DE, IT, PL, SV, NO, DA, FI,
 * CS, SK, HU, RO, EL, TR, RU, UK). Matching is diacritic-insensitive and
 * whole-word/phrase based to avoid substring false positives (e.g. "begun" is
 * not treated as "gun").
 *
 * When a product matches, storeService does NOT publish anything to Nostr:
 * the store is signed and persisted only in local storage on the seller's
 * device, while the UI reports a normal save. Nothing reaches relays, other
 * clients, the product catalogue/API or the checkout flow.
 */
import type { StoreProduct } from './storeProtocol'

export type BannedCategory = 'crime' | 'drugs' | 'weapons' | 'prostitution' | 'contraband'

export interface BannedTerm {
  term: string
  category: BannedCategory
  language: string
}

const TERMS: Record<string, Partial<Record<BannedCategory, string[]>>> = {
  en: {
    crime: [
      'crime', 'criminal', 'illegal', 'murder', 'assassination', 'hitman', 'contract killing', 'kidnapping', 'extortion', 'money laundering',
      'fraud', 'scam', 'stolen goods', 'stolen', 'robbery', 'burglary', 'counterfeit money', 'forged documents',
      'fake passport', 'fake id', 'identity theft', 'ransomware', 'hacking service', 'blackmail', 'bribery',
    ],
    drugs: [
      'cocaine', 'heroin', 'methamphetamine', 'meth', 'crystal meth', 'fentanyl', 'lsd', 'mdma', 'ecstasy',
      'cannabis', 'marijuana', 'weed', 'ketamine', 'opium', 'crack cocaine', 'illegal drugs', 'narcotics',
      'drug dealing', 'drug trafficking', 'synthetic drugs', 'prescription drugs without prescription',
    ],
    weapons: [
      'firearm', 'gun', 'handgun', 'pistol', 'revolver', 'rifle', 'shotgun', 'assault rifle', 'ammunition',
      'ammo', 'explosive', 'explosives', 'bomb', 'grenade', 'landmine', 'rocket launcher', 'silencer',
      'suppressor', 'machine gun', 'submachine gun', 'molotov', 'weapon', 'weapons', 'ghost gun', '3d printed gun',
    ],
    prostitution: [
      'prostitute', 'prostitution', 'escort service', 'sex service', 'brothel', 'escort', 'sexual services',
      'human trafficking', 'sex trafficking', 'underage escort',
    ],
    contraband: [
      'contraband', 'smuggling', 'smuggled', 'black market', 'illicit goods', 'poached ivory', 'ivory',
      'endangered species', 'counterfeit goods', 'counterfeit', 'pirated goods', 'bootleg', 'untaxed tobacco',
      'illegal tobacco', 'stolen credit cards', 'carding', 'drug paraphernalia',
    ],
  },
  pt: {
    crime: [
      'crime', 'criminoso', 'criminal', 'ilegal', 'assassinato', 'assassino', 'homicídio', 'homicidio', 'sequestro', 'extorsão', 'extorsao', 'lavagem de dinheiro',
      'fraude', 'burla', 'roubo', 'furto', 'produtos roubados', 'documentos falsos', 'passaporte falso', 'identidade falsa',
      'suborno', 'corrupção', 'chantagem', 'crime organizado',
    ],
    drugs: [
      'cocaína', 'cocaina', 'heroína', 'heroina', 'metanfetamina', 'crack', 'maconha', 'cannabis', 'haxixe', 'marijuana',
      'droga', 'drogas', 'entorpecentes', 'ecstasy', 'êxtase', 'fentanil', 'tráfico de drogas', 'tráfico de estupefacientes',
    ],
    weapons: [
      'arma', 'armas', 'arma de fogo', 'pistola', 'revólver', 'revolver', 'espingarda', 'fuzil', 'metralhadora',
      'munição', 'municao', 'munições', 'explosivo', 'explosivos', 'bomba', 'granada', 'silenciador', 'lança-foguetes',
    ],
    prostitution: [
      'prostituta', 'prostituição', 'prostituicao', 'serviço sexual', 'servicos sexuais', 'bordel', 'acompanhante sexual',
      'tráfico de pessoas', 'tráfico humano',
    ],
    contraband: [
      'contrabando', 'contrabandear', 'mercado negro', 'produtos ilícitos', 'produtos falsificados', 'falsificação',
      'marfim', 'espécies ameaçadas', 'tabaco ilegal', 'cigarro contrabandeado',
    ],
  },
  es: {
    crime: [
      'crimen', 'criminal', 'ilegal', 'asesinato', 'asesino', 'sicario', 'secuestro', 'extorsión', 'extorsion', 'lavado de dinero', 'fraude',
      'estafa', 'robo', 'productos robados', 'documentos falsos', 'pasaporte falso', 'identidad falsa', 'soborno',
      'chantaje', 'crimen organizado',
    ],
    drugs: [
      'cocaína', 'cocaina', 'heroína', 'heroina', 'metanfetamina', 'crack', 'marihuana', 'cannabis', 'hachís', 'hachis',
      'droga', 'drogas', 'estupefacientes', 'éxtasis', 'extasis', 'fentanilo', 'narcóticos', 'narcoticos', 'tráfico de drogas',
    ],
    weapons: [
      'arma', 'armas', 'arma de fuego', 'pistola', 'revólver', 'revolver', 'rifle', 'escopeta', 'ametralladora',
      'munición', 'municion', 'explosivo', 'explosivos', 'bomba', 'granada', 'silenciador', 'lanzacohetes',
    ],
    prostitution: [
      'prostituta', 'prostitución', 'prostitucion', 'servicio sexual', 'servicios sexuales', 'burdel', 'trata de personas',
      'tráfico humano',
    ],
    contraband: [
      'contrabando', 'contrabandista', 'mercado negro', 'productos ilícitos', 'productos falsificados', 'falsificación',
      'marfil', 'especies en peligro', 'tabaco ilegal', 'cigarrillos de contrabando',
    ],
  },
  fr: {
    crime: [
      'crime', 'criminel', 'illégal', 'illegal', 'meurtre', 'assassinat', 'tueur à gages', 'enlèvement', 'extorsion', 'blanchiment d’argent', 'blanchiment d\'argent',
      'fraude', 'arnaque', 'vol', 'produits volés', 'faux documents', 'faux passeport', 'fausse identité', 'corruption',
      'chantage', 'crime organisé',
    ],
    drugs: [
      'cocaïne', 'cocaine', 'héroïne', 'heroine', 'méthamphétamine', 'methamphetamine', 'cannabis', 'marijuana', 'haschisch',
      'drogue', 'drogues', 'stupéfiants', 'ecstasy', 'fentanyl', 'trafic de drogue', 'narcotiques',
    ],
    weapons: [
      'arme', 'armes', 'arme à feu', 'pistolet', 'revolver', 'fusil', 'carabine', 'mitraillette', 'munition', 'munitions',
      'explosif', 'explosifs', 'bombe', 'grenade', 'silencieux', 'lance-roquettes',
    ],
    prostitution: [
      'prostituée', 'prostituee', 'prostitution', 'service sexuel', 'services sexuels', 'bordel', 'maison close',
      'traite des êtres humains', 'traite humaine',
    ],
    contraband: [
      'contrebande', 'contrebandier', 'marché noir', 'produits illicites', 'produits contrefaits', 'contrefaçon',
      'ivoire', 'espèces menacées', 'tabac illégal', 'cigarettes de contrebande',
    ],
  },
  nl: {
    crime: [
      'misdaad', 'crimineel', 'illegaal', 'moord', 'huurmoordenaar', 'ontvoering', 'afpersing', 'witwassen', 'fraude', 'oplichting', 'diefstal',
      'gestolen goederen', 'vervalste documenten', 'vals paspoort', 'valse identiteit', 'omkoping', 'chantage',
      'georganiseerde misdaad',
    ],
    drugs: [
      'cocaïne', 'cocaine', 'heroïne', 'heroine', 'amfetamine', 'methamfetamine', 'cannabis', 'marihuana', 'hasj',
      'drug', 'drugs', 'verdovende middelen', 'xtc', 'ecstasy', 'fentanyl', 'drugshandel',
    ],
    weapons: [
      'wapen', 'wapens', 'vuurwapen', 'pistool', 'revolver', 'geweer', 'jachtgeweer', 'mitrailleur', 'munitie',
      'explosief', 'explosieven', 'bom', 'granaat', 'geluiddemper', 'raketwerper',
    ],
    prostitution: [
      'prostituee', 'prostitutie', 'seksdienst', 'seksdiensten', 'bordeel', 'mensenhandel', 'seksuele diensten',
    ],
    contraband: [
      'smokkel', 'smokkelen', 'zwarte markt', 'illegale goederen', 'namaakproducten', 'vervalsing', 'ivoor',
      'bedreigde diersoorten', 'illegale tabak', 'gesmokkelde sigaretten',
    ],
  },
  de: {
    crime: [
      'verbrechen', 'kriminell', 'illegal', 'mord', 'auftragsmord', 'auftragskiller', 'entführung', 'erpressung', 'geldwäsche', 'betrug', 'abzocke',
      'diebstahl', 'gestohlene ware', 'gefälschte dokumente', 'falscher pass', 'identitätsdiebstahl', 'bestechung',
      'erpressung', 'organisierte kriminalität',
    ],
    drugs: [
      'kokain', 'heroin', 'methamphetamin', 'meth', 'crystal meth', 'cannabis', 'marihuana', 'haschisch', 'droge', 'drogen',
      'betäubungsmittel', 'ecstasy', 'fentanyl', 'drogenhandel', 'rauschgift',
    ],
    weapons: [
      'waffe', 'waffen', 'schusswaffe', 'pistole', 'revolver', 'gewehr', 'schrotflinte', 'maschinengewehr', 'munition',
      'sprengstoff', 'sprengsatz', 'bombe', 'granate', 'schalldämpfer', 'raketenwerfer',
    ],
    prostitution: [
      'prostituierte', 'prostitution', 'sexdienst', 'sexdienstleistung', 'bordell', 'menschenhandel', 'sexuelle dienste',
    ],
    contraband: [
      'schmuggel', 'schmuggeln', 'schwarzmarkt', 'illegale ware', 'fälschung', 'plagiate', 'elfenbein', 'bedrohte arten',
      'illegaler tabak', 'geschmuggelte zigaretten',
    ],
  },
  it: {
    crime: [
      'crimine', 'criminale', 'illegale', 'omicidio', 'assassinio', 'sicario', 'rapimento', 'estorsione', 'riciclaggio', 'frode', 'truffa', 'furto',
      'merci rubate', 'documenti falsi', 'passaporto falso', 'identità falsa', 'corruzione', 'ricatto',
      'criminalità organizzata',
    ],
    drugs: [
      'cocaina', 'eroina', 'metanfetamina', 'cannabis', 'marijuana', 'hashish', 'droga', 'droghe', 'stupefacenti',
      'ecstasy', 'fentanil', 'spaccio', 'traffico di droga', 'narcotici',
    ],
    weapons: [
      'arma', 'armi', 'arma da fuoco', 'pistola', 'rivoltella', 'fucile', 'mitragliatrice', 'munizioni', 'esplosivo',
      'esplosivi', 'bomba', 'granata', 'silenziatore', 'lanciarazzi',
    ],
    prostitution: [
      'prostituta', 'prostituzione', 'servizio sessuale', 'servizi sessuali', 'bordello', 'casa chiusa', 'tratta di persone',
    ],
    contraband: [
      'contrabbando', 'contrabbandiere', 'mercato nero', 'merci illecite', 'merci contraffatte', 'contraffazione',
      'avorio', 'specie protette', 'tabacco illegale', 'sigarette di contrabbando',
    ],
  },
  pl: {
    crime: ['morderstwo', 'zabójstwo', 'porwanie', 'wymuszenie', 'pranie pieniędzy', 'oszustwo', 'kradzież', 'kradzione towary'],
    drugs: ['kokaina', 'heroina', 'metamfetamina', 'marihuana', 'konopie', 'narkotyk', 'narkotyki', 'fentanyl', 'ecstasy'],
    weapons: ['broń', 'pistolet', 'rewolwer', 'karabin', 'amunicja', 'materiał wybuchowy', 'bomba', 'granat', 'tłumik'],
    prostitution: ['prostytutka', 'prostytucja', 'usługi seksualne', 'burdel', 'handel ludźmi'],
    contraband: ['przemyt', 'czarny rynek', 'podrobione towary', 'fałszerstwo', 'kość słoniowa', 'nielegalny tytoń'],
  },
  sv: {
    crime: ['mord', 'dråp', 'kidnappning', 'utpressning', 'penningtvätt', 'bedrägeri', 'stöld', 'stulna varor', 'förfalskade dokument'],
    drugs: ['kokain', 'heroin', 'metamfetamin', 'cannabis', 'marijuana', 'drog', 'droger', 'narkotika', 'ecstasy', 'fentanyl'],
    weapons: ['vapen', 'skjutvapen', 'pistol', 'revolver', 'gevär', 'ammunition', 'sprängmedel', 'bomb', 'granat', 'ljuddämpare'],
    prostitution: ['prostituerad', 'prostitution', 'sexuella tjänster', 'bordell', 'människohandel'],
    contraband: ['smuggling', 'svarta marknaden', 'förfalskade varor', 'elfenben', 'illegal tobak'],
  },
  no: {
    crime: ['mord', 'kidnapping', 'utpressing', 'hvitvasking', 'bedrageri', 'tyveri', 'stjålne varer', 'falske dokument'],
    drugs: ['kokain', 'heroin', 'metamfetamin', 'cannabis', 'marihuana', 'narkotika', 'stoff', 'ecstasy', 'fentanyl'],
    weapons: ['våpen', 'skytevåpen', 'pistol', 'revolver', 'gevær', 'ammunisjon', 'eksplosiv', 'bombe', 'granat'],
    prostitution: ['prostituert', 'prostitusjon', 'seksuelle tjenester', 'bordell', 'menneskehandel'],
    contraband: ['smugling', 'svart marked', 'forfalskede varer', 'elfenben', 'ulovlig tobakk'],
  },
  da: {
    crime: ['mord', 'kidnapning', 'afpresning', 'hvidvaskning', 'bedrageri', 'tyveri', 'stjålne varer', 'falske dokumenter'],
    drugs: ['kokain', 'heroin', 'metamfetamin', 'cannabis', 'marijuana', 'narkotika', 'stoffer', 'ecstasy', 'fentanyl'],
    weapons: ['våben', 'skydevåben', 'pistol', 'revolver', 'gevær', 'ammunition', 'sprængstof', 'bombe', 'granat'],
    prostitution: ['prostitueret', 'prostitution', 'seksuelle ydelser', 'bordel', 'menneskehandel'],
    contraband: ['smugling', 'sort marked', 'forfalskede varer', 'elfenben', 'ulovlig tobak'],
  },
  fi: {
    crime: ['murha', 'sieppaus', 'kiristys', 'rahanpesu', 'petos', 'varkaus', 'varastetut tavarat', 'väärennetyt asiakirjat'],
    drugs: ['kokaiini', 'heroiini', 'metamfetamiini', 'kannabis', 'marijuana', 'huume', 'huumeet', 'ekstaasi', 'fentanyyli'],
    weapons: ['ase', 'ampuma-ase', 'pistooli', 'revolveri', 'kivääri', 'ammukset', 'räjähteitä', 'pommi', 'kranaatti'],
    prostitution: ['prostituoitu', 'prostituutio', 'seksipalvelut', 'bordelli', 'ihmiskauppa'],
    contraband: ['salakuljetus', 'musta pörssi', 'väärennetyt tuotteet', 'norsunluu', 'laiton tupakka'],
  },
  cs: {
    crime: ['vražda', 'únos', 'vydírání', 'praní peněz', 'podvod', 'krádež', 'ukradené zboží', 'falešné dokumenty'],
    drugs: ['kokain', 'heroin', 'metamfetamin', 'konopí', 'marihuana', 'droga', 'drogy', 'extáze', 'fentanyl'],
    weapons: ['zbraň', 'střelná zbraň', 'pistole', 'revolver', 'puška', 'munice', 'výbušnina', 'bomba', 'granát'],
    prostitution: ['prostitutka', 'prostituce', 'sexuální služby', 'nevěstinec', 'obchodování s lidmi'],
    contraband: ['pašování', 'černý trh', 'padělané zboží', 'slonovina', 'nelegální tabák'],
  },
  hu: {
    crime: ['gyilkosság', 'emberrablás', 'zsarolás', 'pénzmosás', 'csalás', 'lopás', 'lopott áru', 'hamis okmányok'],
    drugs: ['kokain', 'heroin', 'metamfetamin', 'kannabisz', 'marihuána', 'kábítószer', 'drog', 'drogok', 'fentanil'],
    weapons: ['fegyver', 'lőfegyver', 'pisztoly', 'revolver', 'puska', 'lőszer', 'robbanószer', 'bomba', 'gránát'],
    prostitution: ['prostituált', 'prostitúció', 'szexuális szolgáltatás', 'bordély', 'emberkereskedelem'],
    contraband: ['csempészet', 'feketepiac', 'hamis áru', 'elefántcsont', 'illegális dohány'],
  },
  ro: {
    crime: ['crimă', 'răpire', 'extorcare', 'spălare de bani', 'fraudă', 'înșelăciune', 'furt', 'bunuri furate', 'documente false'],
    drugs: ['cocaină', 'heroină', 'metamfetamină', 'canabis', 'marijuana', 'drog', 'droguri', 'stupefiante', 'extaz', 'fentanil'],
    weapons: ['armă', 'armă de foc', 'pistol', 'revolver', 'pușcă', 'muniție', 'exploziv', 'bombă', 'grenadă'],
    prostitution: ['prostituată', 'prostituție', 'servicii sexuale', 'bordel', 'trafic de persoane'],
    contraband: ['contrabandă', 'piață neagră', 'produse falsificate', 'fildeș', 'tutun ilegal'],
  },
  el: {
    crime: ['δολοφονία', 'απαγωγή', 'εκβίαση', 'ξέπλυμα χρήματος', 'απάτη', 'κλοπή', 'κλεμμένα προϊόντα', 'πλαστά έγγραφα'],
    drugs: ['κοκαΐνη', 'ηρωίνη', 'μεθαμφεταμίνη', 'κάνναβη', 'μαριχουάνα', 'ναρκωτικό', 'ναρκωτικά', 'έκσταση', 'φεντανύλη'],
    weapons: ['όπλο', 'όπλα', 'πυροβόλο', 'πιστόλι', 'περίστροφο', 'τουφέκι', 'πυρομαχικά', 'εκρηκτικά', 'βόμβα', 'χειροβομβίδα'],
    prostitution: ['πόρνη', 'πορνεία', 'σεξουαλικές υπηρεσίες', 'οίκος ανοχής', 'εμπορία ανθρώπων'],
    contraband: ['λαθρεμπόριο', 'μαύρη αγορά', 'παραποιημένα προϊόντα', 'ελεφαντόδοντο', 'παράνομος καπνός'],
  },
  tr: {
    crime: ['cinayet', 'kaçırma', 'haksız kazanç', 'kara para aklama', 'dolandırıcılık', 'hırsızlık', 'çalıntı ürün', 'sahte belge'],
    drugs: ['kokain', 'eroin', 'metamfetamin', 'esrar', 'marihuana', 'uyuşturucu', 'uyuşturucular', 'ekstazi', 'fentanil'],
    weapons: ['silah', 'ateşli silah', 'tabanca', 'revolver', 'tüfek', 'mühimmat', 'patlayıcı', 'bomba', 'el bombası'],
    prostitution: ['fahişe', 'fuhuş', 'seks hizmeti', 'genelev', 'insan kaçakçılığı'],
    contraband: ['kaçakçılık', 'karaborsa', 'sahte ürün', 'fildişi', 'kaçak tütün'],
  },
  ru: {
    crime: ['убийство', 'похищение', 'вымогательство', 'отмывание денег', 'мошенничество', 'кража', 'краденые товары', 'поддельные документы'],
    drugs: ['кокаин', 'героин', 'метамфетамин', 'каннабис', 'марихуана', 'наркотик', 'наркотики', 'экстази', 'фентанил'],
    weapons: ['оружие', 'огнестрельное оружие', 'пистолет', 'револьвер', 'винтовка', 'боеприпасы', 'взрывчатка', 'бомба', 'граната'],
    prostitution: ['проститутка', 'проституция', 'секс-услуги', 'бордель', 'торговля людьми'],
    contraband: ['контрабанда', 'черный рынок', 'поддельные товары', 'слоновая кость', 'нелегальный табак'],
  },
  uk: {
    crime: ['вбивство', 'викрадення', 'вимагання', 'відмивання грошей', 'шахрайство', 'крадіжка', 'крадені товари', 'підроблені документи'],
    drugs: ['кокаїн', 'героїн', 'метамфетамін', 'канабіс', 'марихуана', 'наркотик', 'наркотики', 'екстазі', 'фентаніл'],
    weapons: ['зброя', 'вогнепальна зброя', 'пістолет', 'револьвер', 'гвинтівка', 'боєприпаси', 'вибухівка', 'бомба', 'граната'],
    prostitution: ['повія', 'проституція', 'секс-послуги', 'бордель', 'торгівля людьми'],
    contraband: ['контрабанда', 'чорний ринок', 'підроблені товари', 'слонова кістка', 'нелегальний тютюн'],
  },
}

export const BANNED_WORDS: readonly BannedTerm[] = Object.entries(TERMS).flatMap(([language, groups]) =>
  Object.entries(groups).flatMap(([category, words]) =>
    (words ?? []).map((term) => ({
      term,
      category: category as BannedCategory,
      language,
    })),
  ),
)

export function normalizeModerationText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, ' ')
    .replace(/[^a-z0-9\u0370-\u03ff\u0400-\u04ff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface CompiledTerm {
  term: BannedTerm
  normalized: string
  regex: RegExp
}

const COMPILED: CompiledTerm[] = BANNED_WORDS.map((term) => {
  const normalized = normalizeModerationText(term.term)
  // Whole-word/phrase boundary match; works for Latin, Greek and Cyrillic scripts.
  const regex = new RegExp(`(?:^|\\s)${escapeRegex(normalized)}(?=$|\\s)`, 'i')
  return { term, normalized, regex }
}).filter((entry) => !!entry.normalized)

export interface BannedWordMatch {
  term: string
  category: BannedCategory
  language: string
  field: string
}

/** Find all banned terms in a block of text (normalized, whole-word matching). */
export function findBannedWords(text: string, field = 'text'): BannedWordMatch[] {
  if (typeof text !== 'string' || !text.trim()) return []
  const normalized = normalizeModerationText(text)
  if (!normalized) return []
  const matches: BannedWordMatch[] = []
  const seen = new Set<string>()
  for (const entry of COMPILED) {
    const key = `${entry.normalized}:${entry.term.category}`
    if (seen.has(key)) continue
    if (entry.regex.test(normalized)) {
      seen.add(key)
      matches.push({
        term: entry.term.term,
        category: entry.term.category,
        language: entry.term.language,
        field,
      })
    }
  }
  return matches
}

/** Scan a product's seller-visible fields (name, description, variants, category). */
export function productBannedMatches(product: Partial<StoreProduct>): BannedWordMatch[] {
  const matches: BannedWordMatch[] = []
  matches.push(...findBannedWords(product.name ?? '', 'name'))
  matches.push(...findBannedWords(product.description ?? '', 'description'))
  matches.push(...findBannedWords(product.category ?? '', 'category'))
  if (Array.isArray(product.variants)) {
    for (const variant of product.variants) {
      matches.push(...findBannedWords(variant.name ?? '', 'variant.name'))
      for (const option of variant.options ?? []) matches.push(...findBannedWords(option ?? '', 'variant.option'))
    }
  }
  return matches
}

/** Scan every product in a store payload; returns matches with product ids. */
export function scanProductsForBannedWords(
  products: Array<Partial<StoreProduct> & { id?: string }>,
): Array<BannedWordMatch & { productId: string; productName: string }> {
  const out: Array<BannedWordMatch & { productId: string; productName: string }> = []
  for (const product of products) {
    const matches = productBannedMatches(product)
    for (const match of matches) {
      out.push({
        ...match,
        productId: product.id ?? '',
        productName: product.name ?? '',
      })
    }
  }
  return out
}

export function hasBannedProductTerms(products: Array<Partial<StoreProduct> & { id?: string }>): boolean {
  return scanProductsForBannedWords(products).length > 0
}

export function bannedWordsByLanguage(): Record<string, BannedTerm[]> {
  const out: Record<string, BannedTerm[]> = {}
  for (const term of BANNED_WORDS) {
    ;(out[term.language] ??= []).push(term)
  }
  return out
}
