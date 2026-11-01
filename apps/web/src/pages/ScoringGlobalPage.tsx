import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Button,
  DataTable,
  EmptyState,
  FormField,
  ListCard,
  ListRow,
  NumberField,
  NumberStepper,
  PageHeader,
  RowActions,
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
import { fetchSeries } from '../api/series';
import {
  ScoringRequestError,
  categoriesOf,
  cleanProfile,
  fetchGlobalScoring,
  previewGlobalScoring,
  profilePatch,
  resetGlobalScoring,
  saveGlobalScoring,
  scoringErrorLabel,
  scoringWeightKey,
  seederWeightKey,
  valueSetsOf,
} from '../api/scoring';
import type {
  AttributeRule,
  ReleaseVerdict,
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringPreviewRow,
  ScoringProfile,
  ScoringValueSets,
  ValueSetName,
} from '../api/scoring';

/**
 * `/scoring` — the one global rules screen (task T11.3).
 *
 * The screen is the value-set editor the per-series page could not be: every subtitle token,
 * resolution, codec, source, seeder tier, Nyaa category and title term is addable and removable,
 * and one profile feeds every series that has no override. The header owns save/reset/discard so
 * they work from any of the four numbered tabs; nothing here scores a release — the API is the
 * single source of truth.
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

const VALUE_SECTIONS: readonly { name: ValueSetName; title: string; subtitle: string }[] = [
  {
    name: 'subtitles',
    title: 'Legendas',
    subtitle:
      'O que o título do lançamento revela sobre as legendas; a ordem decide o primeiro casamento.',
  },
  {
    name: 'resolutions',
    title: 'Resolução',
    subtitle: 'A resolução do vídeo, do 2160p ao 480p; a primeira que casar vale os pontos.',
  },
  {
    name: 'codecs',
    title: 'Codec',
    subtitle: 'O codec de vídeo do arquivo (AV1, H.265, H.264) e quanto cada um soma.',
  },
  {
    name: 'sources',
    title: 'Fonte',
    subtitle: 'De onde o lançamento veio: Blu-ray, WEB, TV ou DVD.',
  },
] as const;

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

const errorList = (error: unknown): string[] => {
  if (error instanceof ScoringRequestError) return error.errors.map(scoringErrorLabel);
  return [error instanceof Error ? error.message : 'Não foi possível concluir a ação.'];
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
  set: ValueSetName,
  rule: AttributeRule,
): number => {
  const key = scoringWeightKey(set, rule.id);
  const savedRule =
    saved === null ? undefined : valueSetsOf(saved)[set].find((r) => r.id === rule.id);
  if (key === null || savedRule === undefined) return rule.weight;
  return profile.weights[key] ?? rule.weight;
};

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
  removable: boolean;
  onLabelChange: (label: string) => void;
  onPatternsChange: (patterns: string[]) => void;
  onWeightChange: (weight: number) => void;
  onRemove: () => void;
}

/** One value rule: label, title patterns, points and the remove action (except for `unknown`). */
const ValueRow = ({
  title,
  rule,
  index,
  weight,
  removable,
  onLabelChange,
  onPatternsChange,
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
        display: 'grid',
        gridTemplateColumns: 'minmax(140px, 1fr) minmax(200px, 1.6fr) 92px auto',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <TextInput
        ref={labelInput}
        aria-label={`Rótulo do valor ${index + 1} de ${title}`}
        placeholder="Rótulo"
        value={rule.label ?? ''}
        onChange={(event) => onLabelChange(event.target.value)}
      />
      <TagInput
        value={rule.patterns}
        onChange={onPatternsChange}
        inputAriaLabel={`Padrões do valor ${index + 1} de ${title}`}
        addLabel={`Adicionar padrão a ${displayName}`}
        removeLabel={(pattern) => `Remover padrão ${pattern}`}
        emptyLabel="Nenhum padrão (valor de reserva)"
        placeholder="Padrão do título"
      />
      <NumberStepper
        ariaLabel={`Peso de ${displayName} em ${title}`}
        min={-100}
        max={100}
        step={1}
        value={weight}
        onChange={onWeightChange}
      />
      {removable ? (
        <RowActions
          onEdit={() => labelInput.current?.focus()}
          onDelete={onRemove}
          editLabel={`Editar ${displayName}`}
          deleteLabel={`Remover ${displayName}`}
          cancelLabel="Cancelar"
        />
      ) : (
        <span aria-hidden="true" />
      )}
    </ListRow>
  );
};

interface SeederRowProps {
  index: number;
  minSeeders: number;
  weight: number;
  onMinSeedersChange: (minSeeders: number) => void;
  onWeightChange: (weight: number) => void;
  onRemove: () => void;
}

/** One seeder tier: the threshold and the points a release reaching it earns. */
const SeederRow = ({
  index,
  minSeeders,
  weight,
  onMinSeedersChange,
  onWeightChange,
  onRemove,
}: SeederRowProps): ReactElement => (
  <ListRow
    borderBottom
    style={{
      display: 'grid',
      gridTemplateColumns: 'minmax(160px, 1fr) 92px auto',
      alignItems: 'center',
      gap: 12,
    }}
  >
    <NumberField
      label="Seeders mínimos"
      ariaLabel={`Seeders mínimos do nível ${index + 1}`}
      min={1}
      max={100000}
      step={1}
      value={minSeeders}
      onChange={onMinSeedersChange}
    />
    <NumberStepper
      ariaLabel={`Peso do nível ${minSeeders} seeders`}
      min={-100}
      max={100}
      step={1}
      value={weight}
      onChange={onWeightChange}
    />
    <RowActions
      onEdit={() => undefined}
      onDelete={onRemove}
      editLabel={`Editar nível ${minSeeders} de seeders`}
      deleteLabel={`Remover nível ${minSeeders} de seeders`}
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

  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState<number | null>(null);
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
  }, [profile, selectedSeriesId]);

  const updateRule = useCallback(
    (set: ValueSetName, index: number, update: (rule: AttributeRule) => AttributeRule): void => {
      setProfile((current) => {
        if (current === null) return current;
        const sets = valueSetsOf(current);
        const rules = sets[set];
        const rule = rules[index];
        if (rule === undefined) return current;
        const nextRules = rules.map((entry, position) =>
          position === index ? update(rule) : entry,
        );
        return { ...current, values: { ...sets, [set]: nextRules } };
      });
    },
    [],
  );

  const handleLabelChange = useCallback(
    (set: ValueSetName, index: number, label: string): void => {
      const savedIds = new Set(
        (savedProfile === null ? [] : valueSetsOf(savedProfile)[set]).map((rule) => rule.id),
      );
      updateRule(set, index, (rule) => {
        const next: AttributeRule = { ...rule, label };
        if (!savedIds.has(rule.id)) next.id = slugify(label);
        return next;
      });
    },
    [savedProfile, updateRule],
  );

  const handlePatternsChange = useCallback(
    (set: ValueSetName, index: number, patterns: string[]): void => {
      updateRule(set, index, (rule) => ({ ...rule, patterns }));
    },
    [updateRule],
  );

  const handleRuleWeight = useCallback(
    (set: ValueSetName, index: number, weight: number): void => {
      setProfile((current) => {
        if (current === null) return current;
        const sets = valueSetsOf(current);
        const rule = sets[set][index];
        if (rule === undefined) return current;
        const key = scoringWeightKey(set, rule.id);
        const isSaved =
          savedProfile !== null && valueSetsOf(savedProfile)[set].some((r) => r.id === rule.id);

        if (isSaved && key !== null) {
          return { ...current, weights: { ...current.weights, [key]: weight } };
        }
        const nextRules = sets[set].map((entry, position) =>
          position === index ? { ...rule, weight } : entry,
        );
        return { ...current, values: { ...sets, [set]: nextRules } };
      });
    },
    [savedProfile],
  );

  const handleRuleRemove = useCallback((set: ValueSetName, index: number): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      const rule = sets[set][index];
      if (rule === undefined) return current;
      const key = scoringWeightKey(set, rule.id);
      const weights = { ...current.weights };
      if (key !== null) delete weights[key];
      return {
        ...current,
        values: { ...sets, [set]: sets[set].filter((_, position) => position !== index) },
        weights,
      };
    });
  }, []);

  const addRule = useCallback((set: ValueSetName): void => {
    setProfile((current) => {
      if (current === null) return current;
      const sets = valueSetsOf(current);
      const rules = sets[set];
      const added: AttributeRule = { id: '', patterns: [], weight: 0 };
      const last = rules[rules.length - 1];
      const nextRules =
        set === 'subtitles' && last !== undefined && last.id === 'unknown'
          ? [...rules.slice(0, -1), added, last]
          : [...rules, added];
      return { ...current, values: { ...sets, [set]: nextRules } };
    });
  }, []);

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
          position === index ? { minSeeders, weight } : entry,
        );
        return { ...current, values: { ...sets, seederTiers: tiers } };
      });
    },
    [savedProfile],
  );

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

  const updateProfile = useCallback((patch: Partial<ScoringProfile>): void => {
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
        setErrors(errorList(error));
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
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: 12,
              alignItems: 'start',
            }}
          >
            {VALUE_SECTIONS.map((section) => {
              const rules = profile.values[section.name];
              return (
                <Section
                  key={section.name}
                  title={section.title}
                  subtitle={section.subtitle}
                  actions={
                    <Button variant="secondary" size="sm" onClick={() => addRule(section.name)}>
                      Adicionar valor
                    </Button>
                  }
                >
                  <ListCard>
                    {rules.map((rule, index) => (
                      <ValueRow
                        key={`${section.name}:${index}`}
                        title={section.title}
                        rule={rule}
                        index={index}
                        weight={weightOfRule(profile, savedProfile, section.name, rule)}
                        removable={!(section.name === 'subtitles' && rule.id === 'unknown')}
                        onLabelChange={(label) => handleLabelChange(section.name, index, label)}
                        onPatternsChange={(patterns) =>
                          handlePatternsChange(section.name, index, patterns)
                        }
                        onWeightChange={(weight) => handleRuleWeight(section.name, index, weight)}
                        onRemove={() => handleRuleRemove(section.name, index)}
                      />
                    ))}
                  </ListCard>
                </Section>
              );
            })}

            <Section
              title="Seeders"
              subtitle="Quantos seeders o torrent tinha no momento da busca; o primeiro nível alcançado vale os pontos."
              actions={
                <Button variant="secondary" size="sm" onClick={addSeederTier}>
                  Adicionar valor
                </Button>
              }
            >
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
                      weight={weight}
                      onMinSeedersChange={(minSeeders) => handleSeederMin(index, minSeeders)}
                      onWeightChange={(nextWeight) => handleSeederWeight(index, nextWeight)}
                      onRemove={() => handleSeederRemove(index)}
                    />
                  );
                })}
              </ListCard>
            </Section>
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
              <div style={{ maxWidth: 420 }}>
                <FormField
                  label="Série"
                  hint="A prévia re-pontua os lançamentos reais desta série; nada é gravado."
                >
                  <Select
                    ariaLabel="Série para a prévia"
                    value={selectedSeriesId}
                    options={seriesOptions}
                    placeholder="Escolha uma série"
                    onChange={(value) => setSelectedSeriesId(Number(value))}
                  />
                </FormField>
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
                  <div>
                    <strong>
                      {preview.changedScore} de {preview.releaseCount} scores mudam,{' '}
                      {preview.changedVerdict} vereditos mudam
                    </strong>
                  </div>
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
