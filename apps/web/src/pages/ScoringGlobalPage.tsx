import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Badge,
  Button,
  DataTable,
  EmptyState,
  FormField,
  ListCard,
  ListRow,
  NumberField,
  NumberStepper,
  PageHeader,
  Section,
  Select,
  Skeleton,
  Switch,
  Tabs,
  TagInput,
  TextInput,
} from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import type { SeriesDTO } from '../api/types';
import { fetchSeries, isEpisodicFormat } from '../api/series';
import {
  DESCRIPTION_TOKENS,
  ScoringRequestError,
  attributeWeightKey,
  categoriesOf,
  cleanProfile,
  fetchGlobalScoring,
  previewGlobalScoring,
  profilePatch,
  resetGlobalScoring,
  saveGlobalScoring,
  scoringErrorLabel,
  seederTierLabel,
  seederWeightKey,
  valueSetsOf,
} from '../api/scoring';
import type {
  AttributeRule,
  AttributeSet,
  AttributeSource,
  ReleaseVerdict,
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringPreviewRow,
  ScoringProfile,
  ScoringValueSets,
} from '../api/scoring';
import { CollapsibleSection } from './components/CollapsibleSection';
import { EpisodePreviewCard } from './components/EpisodePreviewCard';
import { RowIconActions } from './components/RowIconActions';

/**
 * `/scoring` — the one global rules screen (task T11.3, criteria as data in T12.3).
 *
 * The screen is the value-set editor the per-series page could not be: every criterion is a
 * section built from `profile.values.sets`, and each value is addable, renameable and removable;
 * one profile feeds every series that has no override. The header owns save/reset/discard so they
 * work from any of the four numbered tabs; nothing here scores a release — the API is the single
 * source of truth.
 */

interface FormProfile extends ScoringProfile {
  values: ScoringValueSets;
  categories: string[];
}

const toForm = (profile: ScoringProfile): FormProfile => ({
  ...profile,
  values: valueSetsOf(profile),
  categories: categoriesOf(profile),
});

const PREVIEW_DEBOUNCE_MS = 400;

const TABS = [
  { id: 'values', label: '1. Valores' },
  { id: 'search', label: '2. Busca' },
  { id: 'titles', label: '3. Títulos' },
  { id: 'preview', label: '4. Prévia' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const tabLabelOf = (id: TabId): string => TABS.find((item) => item.id === id)?.label ?? id;

const VERDICT_LABELS: Record<ReleaseVerdict, string> = {
  accepted: 'Aprovado',
  rejected: 'Rejeitado',
  unsure: 'Em dúvida',
};

/**
 * The one sentence every criterion section carries (T12.3 asks for no per-criterion copy): the
 * first value whose patterns match the raw title wins and its weight is the points. Nothing blocks
 * a value on its own — the total above zero is what makes a release downloadable (T13.8).
 */
const SECTION_SUBTITLE =
  'A ordem é a regra: o primeiro valor que casar com o título bruto vale os pontos do seu peso. ' +
  'Só é baixado o lançamento com pontuação acima de zero: para nunca querer um valor, dê a ele um ' +
  'peso bem negativo.';

/** The seeders card reads the other source, so it explains its own evaluator. */
const SEEDER_SUBTITLE =
  'A ordem é a regra: a primeira faixa que contiver a contagem de seeders vale os pontos do seu peso. ' +
  'Máximo 0 deixa a faixa aberta (50 ou mais).';

/**
 * Where a rule reads its data from — the one thing that decides which editor it gets. A `title`
 * criterion matches **patterns** against the raw release title; the `seeders` bands compare the
 * **numbers** the torrent carries. The screen names the source on every card and asks for it when a
 * rule is added, so the editor always matches the data behind it.
 */
type RuleSource = 'title' | 'description' | 'seeders';

const SOURCE_LABELS: Record<RuleSource, string> = {
  title: 'Título do torrent',
  description: 'Descrição do torrent',
  seeders: 'Seeders do torrent',
};

const SOURCE_HINTS: Record<RuleSource, string> = {
  title:
    'Lido do nome publicado no indexador: o avaliador é um padrão (texto, curinga ou /regex/).',
  description:
    'Lido da página do torrent, só para o lançamento que o título não decidiu: o avaliador é uma marca embutida (idioma, hardsub/softsub), nunca um padrão do usuário.',
  seeders: 'Lido dos metadados do torrent: o avaliador é uma faixa numérica, com mínimo e máximo.',
};

/**
 * The values a new description criterion starts with (T14.1), ready to score: the languages the
 * page states, priced like the title criterion, and `raw` at -100 because a page that says "sem
 * legenda" settles what the title could not.
 */
const DESCRIPTION_PRESET: readonly AttributeRule[] = [
  { id: 'ptbr', label: 'PT-BR', patterns: [], tokens: ['ptbr'], weight: 12 },
  { id: 'multi', label: 'Multi', patterns: [], tokens: ['multi'], weight: 10 },
  { id: 'raw', label: 'Raw', patterns: [], tokens: ['raw'], weight: -100 },
  { id: 'eng', label: 'Inglês', patterns: [], tokens: ['eng'], weight: 4 },
  { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
];

/** Column widths shared by a card's rows, so every card reads the same way. */
const VALUE_COLUMNS = {
  label: '1 1 180px',
  weight: '0 0 92px',
} as const;

const SEEDER_COLUMNS = { band: '1 1 260px', weight: '0 0 92px' } as const;

/** One hint block above a card's rows naming the columns they fill, in reading order. */
const RowLegend = ({ lines }: { lines: readonly string[] }): ReactElement => (
  <div className="ui-form-hint" style={{ padding: '0 20px 6px' }}>
    {lines.map((line) => (
      <div key={line}>{line}</div>
    ))}
  </div>
);

/** The reserved subtitle fallback; the only criterion with a mandatory last value (T12.1). */
const SUBS_SET_ID = 'subs';

const FALLBACK_NOTE =
  'O último valor, sem padrões, é o valor de reserva: não pode ser removido nem renomeado.';

/** Description criteria say where they read and what a mark is; title ones keep the one sentence. */
const DESCRIPTION_SUBTITLE =
  'Lido da página do torrent, só quando o título não decide: um valor casa por marca embutida ' +
  '(PT-BR, Multi, Raw, Hardsub, Softsub), uma requisição por lançamento sem sinal no título.';

const subtitleOf = (set: AttributeSet): string => {
  const base = set.source === 'description' ? DESCRIPTION_SUBTITLE : SECTION_SUBTITLE;
  return set.id === SUBS_SET_ID || set.source === 'description' ? `${base} ${FALLBACK_NOTE}` : base;
};

const TITLE_FIELDS: readonly {
  key: 'required' | 'preferred' | 'rejected' | 'aliases';
  label: string;
  explanation: string;
  addLabel: string;
}[] = [
  {
    key: 'required',
    label: 'Obrigatórios',
    explanation:
      'Substrings do título bruto que precisam aparecer; se faltar qualquer uma, o lançamento é rejeitado.',
    addLabel: 'Adicionar obrigatório',
  },
  {
    key: 'preferred',
    label: 'Preferidos',
    explanation: 'Substrings do título bruto que somam pontos sem bloquear o lançamento.',
    addLabel: 'Adicionar preferido',
  },
  {
    key: 'rejected',
    label: 'Descartados',
    explanation:
      'Substrings do título bruto que rejeitam o lançamento, qualquer que seja a pontuação.',
    addLabel: 'Adicionar descartado',
  },
  {
    key: 'aliases',
    label: 'Apelidos do título',
    explanation:
      'Padrões do título (texto literal, curinga ou /regex/) que o lançamento precisa casar; vazio libera qualquer título.',
    addLabel: 'Adicionar apelido',
  },
] as const;

const errorList = (error: unknown, labels: Readonly<Record<string, string>> = {}): string[] => {
  if (error instanceof ScoringRequestError) {
    return error.errors.map((entry) => scoringErrorLabel(entry, labels));
  }
  return [error instanceof Error ? error.message : 'Não foi possível concluir a ação.'];
};

/** Criterion id → the label on screen, so a validation error names the new criterion correctly. */
const criteriaLabelsOf = (profile: ScoringProfile | null): Record<string, string> => {
  const labels: Record<string, string> = {};
  if (profile !== null) {
    for (const set of valueSetsOf(profile).sets) labels[set.id] = set.label;
  }
  return labels;
};

const isDirty = (saved: ScoringProfile, current: ScoringProfile): boolean =>
  Object.keys(profilePatch(cleanProfile(saved), cleanProfile(current))).length > 0;

/** `1440P` / `H.265` → a valid rule id (`1440p`, `h265`); empty input stays empty. */
const slugify = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** First positive seeder threshold not used yet, so "Adicionar valor" never creates a duplicate. */
const nextSeederMin = (tiers: readonly { minSeeders: number }[]): number => {
  const used = new Set(tiers.map((tier) => tier.minSeeders));
  let candidate = 1;
  while (used.has(candidate)) candidate += 1;
  return candidate;
};

const weightOfRule = (
  profile: FormProfile,
  saved: ScoringProfile | null,
  set: AttributeSet,
  rule: AttributeRule,
): number => {
  const key = attributeWeightKey(set, rule.id);
  const savedRule =
    saved === null
      ? undefined
      : valueSetsOf(saved)
          .sets.find((entry) => entry.id === set.id)
          ?.values.find((entry) => entry.id === rule.id);
  if (savedRule === undefined && profile.weights[key] === undefined) return rule.weight;
  return profile.weights[key] ?? rule.weight;
};

/** The count the collapsed header of a criterion shows: `1 regra`, `5 regras`. */
const ruleCountLabel = (count: number): string => `${count} ${count === 1 ? 'regra' : 'regras'}`;

/** Fixed label/score columns of the preview; the rows come from the API untouched. */
const PREVIEW_COLUMNS: DataTableColumn<ScoringPreviewRow>[] = [
  { key: 'title', header: 'Título', render: (row) => row.title },
  { key: 'before', header: 'Antes', render: (row) => row.oldScore, align: 'right' },
  { key: 'after', header: 'Depois', render: (row) => row.newScore, align: 'right' },
  {
    key: 'verdict',
    header: 'Veredito',
    render: (row) => `${VERDICT_LABELS[row.oldVerdict]} → ${VERDICT_LABELS[row.newVerdict]}`,
  },
  {
    key: 'reasons',
    header: 'Motivos',
    render: (row) => <span className="ui-form-hint">{row.reasons.slice(0, 3).join(' · ')}</span>,
  },
];

interface ValueRowProps {
  title: string;
  rule: AttributeRule;
  index: number;
  weight: number;
  /** Where the criterion reads: `title` edits patterns, `description` edits built-in marks. */
  source: AttributeSource;
  /** A set with one value keeps it, so the row has no remove action. */
  removable: boolean;
  onLabelChange: (label: string) => void;
  onPatternsChange: (patterns: string[]) => void;
  onTokensChange: (tokens: string[]) => void;
  onWeightChange: (weight: number) => void;
  onRemove: () => void;
}

/**
 * The marks a description value looks for, as toggles over the closed catalogue.
 *
 * There is no text field on purpose (T14.1): the api owns the six regexes, so the reader picks a
 * language and cannot write a rule nobody can review. No mark at all is the set's fallback value.
 */
const TokenPicker = ({
  tokens,
  name,
  title,
  onChange,
}: {
  tokens: readonly string[];
  name: string;
  title: string;
  onChange: (tokens: string[]) => void;
}): ReactElement => (
  <div
    role="group"
    aria-label={`Marcas do valor ${name} em ${title}`}
    style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}
  >
    {DESCRIPTION_TOKENS.map((token) => {
      const active = tokens.includes(token.id);
      return (
        <Button
          key={token.id}
          size="sm"
          variant={active ? 'primary' : 'secondary'}
          aria-pressed={active}
          onClick={() =>
            onChange(active ? tokens.filter((entry) => entry !== token.id) : [...tokens, token.id])
          }
        >
          {token.label}
        </Button>
      );
    })}
    {tokens.length === 0 ? (
      <span className="ui-form-hint">Sem marca: valor de reserva.</span>
    ) : null}
  </div>
);

/**
 * One value rule: the name the reader gives it, the points it is worth, its title patterns and the
 * remove action.
 *
 * The row used to ask for an `id` beside the label and to carry a `Bloqueia` switch (T13.7). Both
 * are gone (T13.8): the id only names the weight key and is derived from the name (`PT-BR → ptbr`),
 * and "never download this" is a very negative weight, because the total above zero is the gate.
 * One editable name and one number is the whole row.
 */
const ValueRow = ({
  title,
  rule,
  index,
  weight,
  source,
  removable,
  onLabelChange,
  onPatternsChange,
  onTokensChange,
  onWeightChange,
  onRemove,
}: ValueRowProps): ReactElement => {
  const labelInput = useRef<HTMLInputElement>(null);
  const name = rule.label !== undefined && rule.label !== '' ? rule.label : rule.id;
  const displayName = name !== '' ? name : `valor ${index + 1}`;

  return (
    <ListRow
      borderBottom
      style={{
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div style={{ flex: VALUE_COLUMNS.label, minWidth: 0 }}>
        <TextInput
          ref={labelInput}
          aria-label={`Rótulo do valor ${index + 1} de ${title}`}
          placeholder="Rótulo"
          value={rule.label ?? ''}
          onChange={(event) => onLabelChange(event.target.value)}
        />
      </div>
      <div style={{ flex: VALUE_COLUMNS.weight }}>
        <NumberStepper
          ariaLabel={`Peso de ${displayName} em ${title}`}
          min={-100}
          max={100}
          step={1}
          value={weight}
          onChange={onWeightChange}
        />
      </div>
      {removable ? (
        <RowIconActions
          onEdit={() => labelInput.current?.focus()}
          onDelete={onRemove}
          editLabel={`Editar ${displayName}`}
          deleteLabel={`Remover ${displayName}`}
          cancelLabel="Cancelar"
        />
      ) : (
        <span aria-hidden="true" />
      )}
      {/* The matcher gets its own line: a `/regex/` chip or six marks are the widest content. */}
      <div style={{ flex: '1 1 100%', minWidth: 0 }}>
        {source === 'description' ? (
          <TokenPicker
            tokens={rule.tokens ?? []}
            name={displayName}
            title={title}
            onChange={onTokensChange}
          />
        ) : (
          <TagInput
            value={rule.patterns}
            onChange={onPatternsChange}
            inputAriaLabel={`Padrões do valor ${index + 1} de ${title}`}
            addLabel={`Adicionar padrão a ${displayName}`}
            removeLabel={(pattern) => `Remover padrão ${pattern}`}
            emptyLabel="Nenhum padrão (valor de reserva)"
            placeholder="Padrão do título"
          />
        )}
      </div>
    </ListRow>
  );
};

interface SeederRowProps {
  index: number;
  minSeeders: number;
  maxSeeders: number | undefined;
  weight: number;
  onMinSeedersChange: (minSeeders: number) => void;
  onMaxSeedersChange: (maxSeeders: number) => void;
  onWeightChange: (weight: number) => void;
  onRemove: () => void;
}

/**
 * One seeder band: the numeric range the torrent's metadata must fall in and the points it earns.
 * This is the `seeders` source's editor — no pattern field, because nothing about a seeder count is
 * written in the title.
 */
const SeederRow = ({
  index,
  minSeeders,
  maxSeeders,
  weight,
  onMinSeedersChange,
  onMaxSeedersChange,
  onWeightChange,
  onRemove,
}: SeederRowProps): ReactElement => (
  <ListRow
    borderBottom
    style={{
      flexWrap: 'wrap',
      alignItems: 'flex-end',
      gap: 12,
    }}
  >
    <div
      style={{
        flex: SEEDER_COLUMNS.band,
        minWidth: 0,
        display: 'flex',
        gap: 8,
        alignItems: 'flex-end',
        flexWrap: 'wrap',
      }}
    >
      <div style={{ flex: '1 1 120px', minWidth: 0 }}>
        <NumberField
          label="Mínimo"
          ariaLabel={`Seeders mínimos da faixa ${index + 1}`}
          min={1}
          max={100000}
          step={1}
          value={minSeeders}
          onChange={onMinSeedersChange}
        />
      </div>
      <div style={{ flex: '1 1 140px', minWidth: 0 }}>
        <NumberField
          label="Máximo"
          ariaLabel={`Seeders máximos da faixa ${index + 1}`}
          min={0}
          max={100000}
          step={1}
          value={maxSeeders ?? 0}
          onChange={onMaxSeedersChange}
        />
      </div>
      <Badge tone="neutral">{seederTierLabel({ minSeeders, maxSeeders, weight })}</Badge>
    </div>
    <div style={{ flex: SEEDER_COLUMNS.weight }}>
      <NumberStepper
        ariaLabel={`Peso da faixa ${seederTierLabel({ minSeeders, maxSeeders, weight })}`}
        min={-100}
        max={100}
        step={1}
        value={weight}
        onChange={onWeightChange}
      />
    </div>
    <RowIconActions
      onDelete={onRemove}
      editLabel={`Editar faixa ${seederTierLabel({ minSeeders, maxSeeders, weight })}`}
      deleteLabel={`Remover faixa ${seederTierLabel({ minSeeders, maxSeeders, weight })}`}
      cancelLabel="Cancelar"
    />
  </ListRow>
);

export function ScoringGlobalPage(): ReactElement {
  const [data, setData] = useState<ScoringDTO | null>(null);
  const [profile, setProfile] = useState<FormProfile | null>(null);
  const [savedProfile, setSavedProfile] = useState<ScoringProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [errorTitle, setErrorTitle] = useState('Não foi possível salvar as regras');
  const [success, setSuccess] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('values');
  /**
   * Which criteria are open. The header line is the category and its rules live underneath it
   * (T13.8): a closed line keeps the tab a list of five criteria instead of five stacked editors.
   */
  const [openSets, setOpenSets] = useState<string[]>([SUBS_SET_ID]);
  const [seedersOpen, setSeedersOpen] = useState(false);
  const [addingSet, setAddingSet] = useState(false);
  /** The source the form is creating: it decides the fields and the button, not a later step. */
  const [newSource, setNewSource] = useState<RuleSource>('title');
  const [newSetLabel, setNewSetLabel] = useState('');
  const [newSetId, setNewSetId] = useState('');
  const [newTierMin, setNewTierMin] = useState(1);
  const [newTierMax, setNewTierMax] = useState(0);

  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState<number | null>(null);
  /** The episode the automatic-download preview measures; `null` = next episode without a file. */
  const [previewEpisode, setPreviewEpisode] = useState<number | null>(null);
  const [preview, setPreview] = useState<ScoringPreviewDTO | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewErrors, setPreviewErrors] = useState<string[]>([]);

  const applyDto = useCallback((dto: ScoringDTO): void => {
    setData(dto);
    setProfile(toForm(dto.profile));
    setSavedProfile(dto.profile);
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      try {
        const dto = await fetchGlobalScoring(signal === undefined ? {} : { signal });
        applyDto(dto);
        setPreview(null);
      } catch (error) {
        if (signal?.aborted !== true) setLoadError(errorList(error)[0] ?? 'Erro ao carregar');
      } finally {
        if (signal?.aborted !== true) setLoading(false);
      }
    },
    [applyDto],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSeries({ signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) setSeries(rows);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setSeriesError(errorList(error)[0] ?? 'Erro ao carregar');
      });
    return () => controller.abort();
  }, []);

  // The preview re-scores stored rows of one series, debounced over every edit.
  useEffect(() => {
    if (profile === null || selectedSeriesId === null) {
      setPreview(null);
      setPreviewing(false);
      return;
    }

    const controller = new AbortController();
    setPreview(null);
    setPreviewErrors([]);
    setPreviewing(true);
    const timer = setTimeout(() => {
      void previewGlobalScoring(selectedSeriesId, cleanProfile(profile), {
        signal: controller.signal,
        ...(previewEpisode === null ? {} : { episode: previewEpisode }),
      })
        .then((dto) => {
          if (!controller.signal.aborted) setPreview(dto);
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setPreviewErrors(errorList(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewing(false);
        });
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [profile, selectedSeriesId, previewEpisode]);

  const toggleSet = useCallback((setId: string): void => {
    setOpenSets((current) =>
      current.includes(setId) ? current.filter((entry) => entry !== setId) : [...current, setId],
    );
  }, []);

  /** Open without toggling: a button that adds a rule must leave the rules visible. */
  const openSet = useCallback((setId: string): void => {
    setOpenSets((current) => (current.includes(setId) ? current : [...current, setId]));
  }, []);

  /** Replace one criterion (found by its stable id) through an updater; `null` means "no change". */
  const updateSet = useCallback(
    (setId: string, update: (set: AttributeSet) => AttributeSet | null): void => {
      setProfile((current) => {
        if (current === null) return current;
        const sets = valueSetsOf(current);
        const set = sets.sets.find((entry) => entry.id === setId);
        if (set === undefined) return current;
        const next = update(set);
        if (next === null) return current;
        return {
          ...current,
          values: {
            ...sets,
            sets: sets.sets.map((entry) => (entry.id === setId ? next : entry)),
          },
        };
      });
    },
    [],
  );

  const updateRule = useCallback(
    (setId: string, index: number, update: (rule: AttributeRule) => AttributeRule): void => {
      updateSet(setId, (set) => {
        const rule = set.values[index];
        if (rule === undefined) return null;
        return {
          ...set,
          values: set.values.map((entry, position) => (position === index ? update(rule) : entry)),
        };
      });
    },
    [updateSet],
  );

  /** Ids the last save already knows: an existing value keeps its id when its label changes. */
  const savedIdsOf = useCallback(
    (setId: string): Set<string> => {
      if (savedProfile === null) return new Set();
      const set = valueSetsOf(savedProfile).sets.find((entry) => entry.id === setId);
      return new Set((set?.values ?? []).map((rule) => rule.id));
    },
    [savedProfile],
  );

  const handleLabelChange = useCallback(
    (setId: string, index: number, label: string): void => {
      const savedIds = savedIdsOf(setId);
      updateRule(setId, index, (rule) => {
        const next: AttributeRule = { ...rule, label };
        if (!savedIds.has(rule.id)) next.id = slugify(label);
        return next;
      });
    },
    [savedIdsOf, updateRule],
  );

  const handlePatternsChange = useCallback(
    (setId: string, index: number, patterns: string[]): void => {
      updateRule(setId, index, (rule) => ({ ...rule, patterns }));
    },
    [updateRule],
  );

  const handleTokensChange = useCallback(
    (setId: string, index: number, tokens: string[]): void => {
      updateRule(setId, index, (rule) => {
        const { tokens: _previous, ...rest } = rule;
        return tokens.length === 0 ? { ...rest, patterns: [] } : { ...rest, tokens };
      });
    },
    [updateRule],
  );

  const handleRuleWeight = useCallback(
    (setId: string, index: number, weight: number): void => {
      setProfile((current) => {
        if (current === null) return current;
        const sets = valueSetsOf(current);
        const set = sets.sets.find((entry) => entry.id === setId);
        const rule = set?.values[index];
        if (set === undefined || rule === undefined) return current;
        const key = attributeWeightKey(set, rule.id);
        const isSaved = savedIdsOf(setId).has(rule.id);
        const usesKey = key !== '' && (isSaved || current.weights[key] !== undefined);

        if (usesKey) {
          return { ...current, weights: { ...current.weights, [key]: weight } };
        }
        return {
          ...current,
          values: {
            ...sets,
            sets: sets.sets.map((entry) =>
              entry.id === setId
                ? {
                    ...entry,
                    values: entry.values.map((value, position) =>
                      position === index ? { ...rule, weight } : value,
                    ),
                  }
                : entry,
            ),
          },
        };
      });
    },
    [savedIdsOf],
  );

  const handleRuleRemove = useCallback((setId: string, index: number): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      const set = sets.sets.find((entry) => entry.id === setId);
      const rule = set?.values[index];
      if (set === undefined || rule === undefined) return current;
      const weights = { ...current.weights };
      delete weights[attributeWeightKey(set, rule.id)];
      return {
        ...current,
        values: {
          ...sets,
          sets: sets.sets.map((entry) =>
            entry.id === setId
              ? { ...entry, values: entry.values.filter((_, position) => position !== index) }
              : entry,
          ),
        },
        weights,
      };
    });
  }, []);

  /** A new value keeps a set's fallback last, so validation is never hit from the screen. */
  const addRule = useCallback((setId: string): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      const set = sets.sets.find((entry) => entry.id === setId);
      if (set === undefined) return current;
      // A new row must carry a matcher: `ptbr` is only a starting mark the reader changes, while
      // the last value of the set stays the matcherless fallback.
      const added: AttributeRule =
        set.source === 'description'
          ? { id: 'novo', patterns: [], tokens: ['ptbr'], weight: 0 }
          : { id: 'novo', patterns: [], weight: 0 };
      const last = set.values[set.values.length - 1];
      const isFallback =
        last !== undefined && (last.tokens ?? []).length === 0 && last.patterns.length === 0;
      const values = isFallback
        ? [...set.values.slice(0, -1), added, last]
        : [...set.values, added];
      return {
        ...current,
        values: {
          ...sets,
          sets: sets.sets.map((entry) => (entry.id === setId ? { ...entry, values } : entry)),
        },
      };
    });
  }, []);

  const handleSetRemove = useCallback((setId: string): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      const set = sets.sets.find((entry) => entry.id === setId);
      if (set === undefined) return current;
      const weights = { ...current.weights };
      for (const rule of set.values) delete weights[attributeWeightKey(set, rule.id)];
      return {
        ...current,
        values: { ...sets, sets: sets.sets.filter((entry) => entry.id !== setId) },
        weights,
      };
    });
  }, []);

  /** One field: the id names the weight keys, so the screen derives it instead of asking (T13.8). */
  const handleNewSetLabel = useCallback((label: string): void => {
    setNewSetLabel(label);
    setNewSetId(slugify(label));
  }, []);

  const resetNewSetForm = useCallback((): void => {
    setAddingSet(false);
    setNewSource('title');
    setNewSetLabel('');
    setNewSetId('');
    setNewTierMin(1);
    setNewTierMax(0);
  }, []);

  const confirmAddSet = useCallback((): void => {
    const id = slugify(newSetId);
    const label = newSetLabel.trim();
    if (id === '' || label === '') return;
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      if (sets.sets.some((entry) => entry.id === id)) return current;
      const added: AttributeSet =
        newSource === 'description'
          ? {
              id,
              label,
              source: 'description',
              values: DESCRIPTION_PRESET.map((rule) => ({ ...rule })),
            }
          : { id, label, values: [{ id: 'novo', patterns: [], weight: 0 }] };
      return { ...current, values: { ...sets, sets: [...sets.sets, added] } };
    });
    setOpenSets((current) => (current.includes(id) ? current : [...current, id]));
    resetNewSetForm();
  }, [newSetId, newSetLabel, newSource, resetNewSetForm]);

  /** The seeders source's "add": a new band appended to the same ordered list the scorer reads. */
  const confirmAddTier = useCallback((): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      return {
        ...current,
        values: {
          ...sets,
          seederTiers: [
            ...sets.seederTiers,
            {
              minSeeders: newTierMin,
              ...(newTierMax >= newTierMin ? { maxSeeders: newTierMax } : {}),
              weight: 0,
            },
          ],
        },
      };
    });
    resetNewSetForm();
  }, [newTierMax, newTierMin, resetNewSetForm]);

  const handleSeederWeight = useCallback(
    (index: number, weight: number): void => {
      setProfile((current) => {
        if (current === null) return current;
        const sets = valueSetsOf(current);
        const tier = sets.seederTiers[index];
        if (tier === undefined) return current;
        const isSaved =
          savedProfile !== null &&
          valueSetsOf(savedProfile).seederTiers.some((s) => s.minSeeders === tier.minSeeders);
        if (isSaved) {
          return {
            ...current,
            weights: { ...current.weights, [seederWeightKey(tier.minSeeders)]: weight },
          };
        }
        const tiers = sets.seederTiers.map((entry, position) =>
          position === index ? { ...tier, weight } : entry,
        );
        return { ...current, values: { ...sets, seederTiers: tiers } };
      });
    },
    [savedProfile],
  );

  const handleSeederMin = useCallback(
    (index: number, minSeeders: number): void => {
      setProfile((current) => {
        if (current === null) return current;
        const sets = valueSetsOf(current);
        const tier = sets.seederTiers[index];
        if (tier === undefined) return current;
        const savedTier =
          savedProfile === null
            ? undefined
            : valueSetsOf(savedProfile).seederTiers.find(
                (entry) => entry.minSeeders === tier.minSeeders,
              );
        const weight =
          savedTier === undefined
            ? tier.weight
            : (current.weights[seederWeightKey(tier.minSeeders)] ?? tier.weight);
        const tiers = sets.seederTiers.map((entry, position) =>
          position === index ? { ...entry, minSeeders, weight } : entry,
        );
        return { ...current, values: { ...sets, seederTiers: tiers } };
      });
    },
    [savedProfile],
  );

  /** `0` clears the ceiling: the band becomes open-ended (`50+`), exactly like a stored row. */
  const handleSeederMax = useCallback((index: number, maxSeeders: number): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      const tier = sets.seederTiers[index];
      if (tier === undefined) return current;
      const tiers = sets.seederTiers.map((entry, position) => {
        if (position !== index) return entry;
        const { maxSeeders: _previous, ...rest } = entry;
        return maxSeeders > 0 ? { ...rest, maxSeeders } : rest;
      });
      return { ...current, values: { ...sets, seederTiers: tiers } };
    });
  }, []);

  /** The seeders card's own "add": append a band with the first free minimum, open-ended. */
  const addSeederTier = useCallback((): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      return {
        ...current,
        values: {
          ...sets,
          seederTiers: [
            ...sets.seederTiers,
            { minSeeders: nextSeederMin(sets.seederTiers), weight: 0 },
          ],
        },
      };
    });
  }, []);

  const handleSeederRemove = useCallback((index: number): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      const tier = sets.seederTiers[index];
      if (tier === undefined) return current;
      const weights = { ...current.weights };
      delete weights[seederWeightKey(tier.minSeeders)];
      return {
        ...current,
        values: {
          ...sets,
          seederTiers: sets.seederTiers.filter((_, position) => position !== index),
        },
        weights,
      };
    });
  }, []);

  const updateProfile = useCallback((patch: Partial<Omit<ScoringProfile, 'values'>>): void => {
    setProfile((current) => (current === null ? current : { ...current, ...patch }));
  }, []);

  const handleSave = useCallback((): void => {
    if (profile === null) return;
    const clean = cleanProfile(profile);
    const patch = profilePatch(cleanProfile(savedProfile ?? clean), clean);
    setErrors([]);
    setSuccess(null);
    if (Object.keys(patch).length === 0) {
      setSuccess('Nenhuma alteração para salvar.');
      return;
    }

    setSaving(true);
    void saveGlobalScoring(patch)
      .then((dto) => {
        applyDto(dto);
        setPreview(null);
        setSuccess('Regras salvas.');
      })
      .catch((error: unknown) => {
        setErrorTitle('Não foi possível salvar as regras');
        setErrors(errorList(error, criteriaLabelsOf(profile)));
      })
      .finally(() => setSaving(false));
  }, [applyDto, profile, savedProfile]);

  const handleRestore = useCallback((): void => {
    setSaving(true);
    setErrors([]);
    setSuccess(null);
    void resetGlobalScoring()
      .then(() => fetchGlobalScoring())
      .then((dto) => {
        applyDto(dto);
        setPreview(null);
        setSuccess('Regras restauradas para o padrão.');
      })
      .catch((error: unknown) => {
        setErrorTitle('Não foi possível restaurar o padrão');
        setErrors(errorList(error));
      })
      .finally(() => setSaving(false));
  }, [applyDto]);

  const handleDiscard = useCallback((): void => {
    setSaving(true);
    setErrors([]);
    setSuccess(null);
    void fetchGlobalScoring()
      .then((dto) => {
        applyDto(dto);
        setPreview(null);
        setSuccess('Alterações descartadas.');
      })
      .catch((error: unknown) => {
        setErrorTitle('Não foi possível recarregar as regras');
        setErrors(errorList(error));
      })
      .finally(() => setSaving(false));
  }, [applyDto]);

  const seriesOptions = useMemo(
    () =>
      series.map((row) => ({
        value: row.id,
        label: row.titleRomaji !== '' ? row.titleRomaji : (row.titleEnglish ?? `Série ${row.id}`),
      })),
    [series],
  );

  /** `true` when the chosen entry is a series, i.e. when an episode can be simulated (T14.2). */
  const selectedIsEpisodic = useMemo(() => {
    const row = series.find((entry) => entry.id === selectedSeriesId);
    return row !== undefined && isEpisodicFormat(row.format);
  }, [series, selectedSeriesId]);

  if (loading) {
    return (
      <div
        role="status"
        aria-label="Carregando regras de pontuação"
        style={{ display: 'grid', gap: 12 }}
      >
        <Skeleton width="50%" height={28} />
        <Skeleton width="100%" height={220} />
        <Skeleton width="100%" height={260} />
      </div>
    );
  }

  if (loadError !== null || data === null || profile === null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar as regras de pontuação"
        action={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            Tentar novamente
          </Button>
        }
      >
        {loadError ?? 'Resposta vazia do servidor.'}
      </Alert>
    );
  }

  const dirty = savedProfile !== null && isDirty(savedProfile, profile);
  const newSetIdTaken =
    slugify(newSetId) !== '' && profile.values.sets.some((set) => set.id === slugify(newSetId));
  const subtitle = [
    data.stored
      ? 'Perfil global salvo; as séries sem regras próprias seguem esta lista.'
      : 'Usando o padrão do sistema.',
    ...(dirty ? ['Há alterações não salvas.'] : []),
  ].join(' ');

  return (
    <section className="scoring-page" style={{ display: 'grid', gap: 16 }}>
      <PageHeader
        title="Regras de pontuação"
        subtitle={subtitle}
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? 'Salvando…' : 'Salvar'}
            </Button>
            <Button variant="secondary" onClick={handleRestore} disabled={saving}>
              Restaurar padrão
            </Button>
            <Button variant="secondary" onClick={handleDiscard} disabled={saving}>
              Descartar
            </Button>
          </div>
        }
      />

      {success !== null ? (
        <Alert tone="success" title="Tudo certo">
          {success}
        </Alert>
      ) : null}

      {errors.length > 0 ? (
        <Alert tone="danger" title={errorTitle}>
          <ul style={{ display: 'grid', gap: 2 }}>
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <Tabs
        items={[...TABS]}
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        ariaLabel="Grupos de regras globais"
      />

      <div role="tabpanel" aria-label={tabLabelOf(tab)} style={{ display: 'grid', gap: 16 }}>
        {tab === 'values' ? (
          <div style={{ display: 'grid', gap: 12 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <span className="ui-card-subtitle">
                Cada regra declara de onde lê o dado: o título do torrent vira padrão de texto, a
                descrição do torrent vira marca embutida (lida só quando o título não decide) e os
                metadados viram faixa numérica. O primeiro item que casar vale os pontos.
              </span>
              {addingSet ? null : (
                <Button variant="secondary" size="sm" onClick={() => setAddingSet(true)}>
                  Adicionar regra
                </Button>
              )}
            </div>

            {addingSet ? (
              <Section
                title="Nova regra"
                subtitle="A fonte decide o avaliador: título é padrão de texto, descrição é marca embutida, seeders é faixa numérica."
              >
                <div style={{ display: 'grid', gap: 12 }}>
                  <FormField label="Fonte da regra" hint={SOURCE_HINTS[newSource]}>
                    <Select
                      ariaLabel="Fonte da regra"
                      value={newSource}
                      options={[
                        { value: 'title', label: SOURCE_LABELS.title },
                        { value: 'description', label: SOURCE_LABELS.description },
                        { value: 'seeders', label: SOURCE_LABELS.seeders },
                      ]}
                      onChange={(value) => setNewSource(value as RuleSource)}
                    />
                  </FormField>

                  {newSource === 'seeders' ? (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 12,
                        alignItems: 'flex-end',
                      }}
                    >
                      <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                        <NumberField
                          label="Seeders mínimos"
                          ariaLabel="Seeders mínimos da nova faixa"
                          min={1}
                          max={100000}
                          step={1}
                          value={newTierMin}
                          onChange={setNewTierMin}
                        />
                      </div>
                      <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                        <NumberField
                          label="Seeders máximos (0 = sem limite)"
                          ariaLabel="Seeders máximos da nova faixa"
                          min={0}
                          max={100000}
                          step={1}
                          value={newTierMax}
                          onChange={setNewTierMax}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Button
                          size="sm"
                          onClick={confirmAddTier}
                          disabled={newTierMax > 0 && newTierMax < newTierMin}
                        >
                          Criar faixa
                        </Button>
                        <Button variant="secondary" size="sm" onClick={resetNewSetForm}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 12,
                        alignItems: 'flex-end',
                      }}
                    >
                      <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                        <FormField
                          label="Rótulo do critério"
                          hint="Como o critério aparece na tela; o identificador sai daqui."
                          error={
                            newSetIdTaken
                              ? 'Já existe um critério com esse identificador.'
                              : undefined
                          }
                        >
                          <TextInput
                            value={newSetLabel}
                            placeholder="Áudio"
                            invalid={newSetIdTaken}
                            onChange={(event) => handleNewSetLabel(event.target.value)}
                          />
                        </FormField>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Button
                          size="sm"
                          onClick={confirmAddSet}
                          disabled={
                            slugify(newSetId) === '' || newSetLabel.trim() === '' || newSetIdTaken
                          }
                        >
                          Criar critério
                        </Button>
                        <Button variant="secondary" size="sm" onClick={resetNewSetForm}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </Section>
            ) : null}

            <div style={{ display: 'grid', gap: 12 }}>
              {profile.values.sets.map((set) => (
                <CollapsibleSection
                  key={set.id}
                  title={set.label}
                  open={openSets.includes(set.id)}
                  onToggle={() => toggleSet(set.id)}
                  meta={
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <Badge tone={set.source === 'description' ? 'accent' : 'info'}>
                        {SOURCE_LABELS[set.source ?? 'title']}
                      </Badge>
                      <Badge tone="neutral">{ruleCountLabel(set.values.length)}</Badge>
                    </span>
                  }
                  subtitle={subtitleOf(set)}
                  actions={
                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
                    >
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          openSet(set.id);
                          addRule(set.id);
                        }}
                      >
                        Adicionar valor
                      </Button>
                      {set.id === SUBS_SET_ID ? null : (
                        <Button variant="danger" size="sm" onClick={() => handleSetRemove(set.id)}>
                          Remover critério
                        </Button>
                      )}
                    </div>
                  }
                >
                  <RowLegend
                    lines={
                      set.source === 'description'
                        ? ['Rótulo · Peso', 'Marcas da descrição']
                        : ['Rótulo · Peso', 'Padrões do título']
                    }
                  />
                  <ListCard>
                    {set.values.map((rule, index) => (
                      <ValueRow
                        key={`${set.id}:${index}`}
                        title={set.label}
                        rule={rule}
                        index={index}
                        weight={weightOfRule(profile, savedProfile, set, rule)}
                        source={set.source ?? 'title'}
                        removable={
                          set.values.length > 1 &&
                          !(set.id === SUBS_SET_ID && rule.id === 'unknown')
                        }
                        onLabelChange={(label) => handleLabelChange(set.id, index, label)}
                        onPatternsChange={(patterns) =>
                          handlePatternsChange(set.id, index, patterns)
                        }
                        onTokensChange={(tokens) => handleTokensChange(set.id, index, tokens)}
                        onWeightChange={(weight) => handleRuleWeight(set.id, index, weight)}
                        onRemove={() => handleRuleRemove(set.id, index)}
                      />
                    ))}
                  </ListCard>
                </CollapsibleSection>
              ))}

              <CollapsibleSection
                title="Seeders"
                open={seedersOpen}
                onToggle={() => setSeedersOpen((current) => !current)}
                meta={
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Badge tone="accent">{SOURCE_LABELS.seeders}</Badge>
                    <Badge tone="neutral">
                      {ruleCountLabel(profile.values.seederTiers.length)}
                    </Badge>
                  </span>
                }
                subtitle={SEEDER_SUBTITLE}
                actions={
                  <Button variant="secondary" size="sm" onClick={addSeederTier}>
                    Adicionar faixa
                  </Button>
                }
              >
                <RowLegend lines={['Mínimo · Máximo · Peso']} />
                <ListCard>
                  {profile.values.seederTiers.map((tier, index) => {
                    const savedTier =
                      savedProfile === null
                        ? undefined
                        : valueSetsOf(savedProfile).seederTiers.find(
                            (entry) => entry.minSeeders === tier.minSeeders,
                          );
                    const weight =
                      savedTier === undefined
                        ? tier.weight
                        : (profile.weights[seederWeightKey(tier.minSeeders)] ?? tier.weight);
                    return (
                      <SeederRow
                        key={`seeder:${index}`}
                        index={index}
                        minSeeders={tier.minSeeders}
                        maxSeeders={tier.maxSeeders}
                        weight={weight}
                        onMinSeedersChange={(minSeeders) => handleSeederMin(index, minSeeders)}
                        onMaxSeedersChange={(maxSeeders) => handleSeederMax(index, maxSeeders)}
                        onWeightChange={(nextWeight) => handleSeederWeight(index, nextWeight)}
                        onRemove={() => handleSeederRemove(index)}
                      />
                    );
                  })}
                </ListCard>
              </CollapsibleSection>
            </div>
          </div>
        ) : null}

        {tab === 'search' ? (
          <Section
            title="Busca nos indexadores"
            subtitle="O que o sistema pede ao Nyaa e como filtra o que volta."
          >
            <div style={{ display: 'grid', gap: 16, maxWidth: 640 }}>
              <TagInput
                label="Categorias do Nyaa"
                hint="Cada id é uma requisição de categoria ao Nyaa (1_3 = inglês, 1_2 = não inglês)."
                value={profile.categories}
                onChange={(categories) => updateProfile({ categories })}
                inputAriaLabel="Nova categoria do Nyaa"
                addLabel="Adicionar categoria"
                removeLabel={(category) => `Remover categoria ${category}`}
                emptyLabel="Nenhuma categoria configurada"
                placeholder="1_3"
              />

              <FormField
                label="Tamanho máximo (GiB)"
                hint="Acima deste tamanho o lançamento perde pontos; 0 desliga o limite."
              >
                <NumberField
                  label="Tamanho máximo"
                  labelHidden
                  ariaLabel="Tamanho máximo em GiB"
                  min={0}
                  step={0.1}
                  value={profile.maxSizeGb ?? 0}
                  onChange={(value) => updateProfile({ maxSizeGb: value <= 0 ? undefined : value })}
                />
              </FormField>

              <Switch
                label="Preferir PT-BR"
                description="Sem uma legenda PT-BR o lançamento não pode ser aprovado, só ficar em dúvida."
                checked={profile.preferPtbr}
                onChange={(preferPtbr) => updateProfile({ preferPtbr })}
              />

              <TagInput
                label="Grupos preferidos"
                hint="Nome exato do grupo de lançamento (token inteiro) que ganha o bônus de grupo."
                value={profile.preferredGroups}
                onChange={(preferredGroups) => updateProfile({ preferredGroups })}
                inputAriaLabel="Novo grupo preferido"
                addLabel="Adicionar grupo"
                removeLabel={(group) => `Remover grupo ${group}`}
                emptyLabel="Nenhum grupo preferido"
                placeholder="SubsPlease"
              />
            </div>
          </Section>
        ) : null}

        {tab === 'titles' ? (
          <Section
            title="Títulos e termos"
            subtitle="Como o título bruto de cada lançamento é comparado com o que você quer."
          >
            <div style={{ display: 'grid', gap: 16, maxWidth: 640 }}>
              {TITLE_FIELDS.map((field) => (
                <TagInput
                  key={field.key}
                  label={field.label}
                  hint={field.explanation}
                  value={profile[field.key]}
                  onChange={(values) => updateProfile({ [field.key]: values })}
                  inputAriaLabel={`Novo termo em ${field.label}`}
                  addLabel={field.addLabel}
                  removeLabel={(term) => `Remover termo ${term}`}
                  emptyLabel="Nenhum termo"
                  placeholder="Termo do título"
                />
              ))}
            </div>
          </Section>
        ) : null}

        {tab === 'preview' ? (
          <Section
            title="Prévia"
            subtitle="O que muda nos lançamentos armazenados com as regras acima."
          >
            <div style={{ display: 'grid', gap: 16 }}>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 320px', maxWidth: 420, minWidth: 0 }}>
                  <FormField
                    label="Série"
                    hint="A prévia re-pontua os lançamentos reais desta série; nada é gravado."
                  >
                    <Select
                      ariaLabel="Série para a prévia"
                      value={selectedSeriesId}
                      options={seriesOptions}
                      placeholder="Escolha uma série"
                      onChange={(value) => {
                        setSelectedSeriesId(Number(value));
                        // Another entry means another next-missing episode (T14.2).
                        setPreviewEpisode(null);
                      }}
                    />
                  </FormField>
                </div>
                {selectedIsEpisodic ? (
                  <div style={{ flex: '0 1 220px', maxWidth: 220, minWidth: 0 }}>
                    <FormField
                      label="Episódio"
                      hint="O episódio que o download automático tentaria; o padrão é o próximo sem arquivo."
                    >
                      <NumberField
                        label="Episódio"
                        labelHidden
                        ariaLabel="Episódio da prévia do download"
                        min={1}
                        max={9999}
                        step={1}
                        value={previewEpisode ?? preview?.episodePreview?.episode ?? 1}
                        onChange={(value) => setPreviewEpisode(value)}
                      />
                    </FormField>
                  </div>
                ) : null}
              </div>

              {seriesError !== null ? (
                <Alert tone="danger" title="Não foi possível carregar a biblioteca">
                  {seriesError}
                </Alert>
              ) : null}

              {previewErrors.length > 0 ? (
                <Alert tone="danger" title="Não foi possível calcular a prévia">
                  <ul style={{ display: 'grid', gap: 2 }}>
                    {previewErrors.map((error) => (
                      <li key={error}>{error}</li>
                    ))}
                  </ul>
                </Alert>
              ) : null}

              {selectedSeriesId === null ? (
                <EmptyState
                  title="Escolha uma série para a prévia"
                  description="A prévia precisa de uma série da biblioteca com lançamentos armazenados para comparar."
                />
              ) : preview !== null && preview.releaseCount === 0 ? (
                <EmptyState
                  title="Sem lançamentos armazenados"
                  description="Esta série ainda não tem lançamentos salvos para comparar; a prévia não inventa linhas."
                />
              ) : preview !== null ? (
                <div style={{ display: 'grid', gap: 10 }}>
                  <div style={{ display: 'grid', gap: 4 }}>
                    <strong>
                      {preview.changedScore} de {preview.releaseCount} scores mudam,{' '}
                      {preview.changedVerdict} vereditos mudam
                    </strong>
                    {preview.describedRows !== undefined && preview.describedRows > 0 ? (
                      <span className="ui-form-hint">
                        {preview.describedRows} lançamento(s) lidos na página do torrent:{' '}
                        {preview.descriptionFetches ?? 0} baixada(s),{' '}
                        {preview.descriptionCacheHits ?? 0} do cache,{' '}
                        {preview.descriptionFailures ?? 0} falha(s),{' '}
                        {((preview.descriptionElapsedMs ?? 0) / 1000).toFixed(1)}s.
                      </span>
                    ) : null}
                  </div>
                  {preview.episodePreview !== undefined && preview.episodePreview !== null ? (
                    <EpisodePreviewCard preview={preview.episodePreview} />
                  ) : null}
                  <DataTable
                    ariaLabel="Prévia da pontuação global"
                    columns={PREVIEW_COLUMNS}
                    rows={preview.rows}
                    rowKey={(row) => String(row.id)}
                  />
                </div>
              ) : (
                <div className="ui-card-subtitle" role="status">
                  {previewing ? 'Calculando a prévia…' : 'Selecione uma série para começar.'}
                </div>
              )}
            </div>
          </Section>
        ) : null}
      </div>
    </section>
  );
}
