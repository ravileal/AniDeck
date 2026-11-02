import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Button,
  DataTable,
  EmptyState,
  FormField,
  ListCard,
  ListRow,
  NumberStepper,
  PageHeader,
  Section,
  Skeleton,
  Switch,
  Tabs,
  Textarea,
  TextInput,
} from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ScoringRequestError,
  cleanProfile,
  fetchScoring,
  previewScoring,
  resetSeriesScoring,
  saveScoring,
  scoringErrorLabel,
  seriesProfilePatch,
} from '../api/scoring';
import type {
  ScoringAttributeGroup,
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringPreviewRow,
  ScoringProfile,
  ScoringProfileSource,
} from '../api/scoring';

/**
 * `/series/:id/scoring` — the per-series override of the scoring rules (T9.11, setup layout in
 * T9.13, global inheritance in T11.4).
 *
 * The screen follows the setup pattern instead of one long scroll: a `PageHeader` that owns
 * save/restore/discard, and four numbered tabs — the attribute weights, the five title lists, the
 * size/language rules and the debounced preview. Each tab body renders one panel at a time; the
 * page draws the `role="tabpanel"` wrapper itself because `Tabs` only renders the tab strip.
 *
 * A series stores only what it changes. The value sets and Nyaa categories are global and are
 * shown here read-only; the weight inputs read the key the API names per value
 * (`attributes[].value.key`), so a value added on `/scoring` is editable here without a code
 * change. Nothing here scores a release — the API is the single source of truth.
 */

const LIST_FIELDS: readonly {
  key: 'required' | 'preferred' | 'rejected' | 'aliases' | 'preferredGroups';
  label: string;
  explanation: string;
}[] = [
  {
    key: 'required',
    label: 'Obrigatórios',
    explanation:
      'Substrings do título que precisam estar presentes; se faltar qualquer uma, o lançamento é rejeitado.',
  },
  {
    key: 'preferred',
    label: 'Preferidos',
    explanation: 'Substrings do título que somam pontos sem bloquear o lançamento.',
  },
  {
    key: 'rejected',
    label: 'Descartados',
    explanation: 'Substrings do título que rejeitam o lançamento, qualquer que seja a pontuação.',
  },
  {
    key: 'aliases',
    label: 'Apelidos do título',
    explanation:
      'Padrões do título (texto literal, curinga ou /regex/) que o lançamento precisa casar; vazio libera qualquer título.',
  },
  {
    key: 'preferredGroups',
    label: 'Grupos preferidos',
    explanation: 'Nome exato do grupo de lançamento (token inteiro) que ganha o bônus de grupo.',
  },
];

/**
 * What each fixed attribute group actually scores — the tab shows the weights, this says why.
 * The keys are data (a criterion added on `/scoring` is not listed here), so {@link groupSubtitle}
 * falls back to one generic sentence instead of hiding the new block.
 */
const GROUP_SUBTITLES: Readonly<Record<string, string>> = {
  subs: 'O que as legendas do lançamento trazem: PT-BR soma, inglês pode perder pontos.',
  resolution: 'A resolução do vídeo, do 2160p ao 480p.',
  codec: 'O codec de vídeo do arquivo (AV1, H.265 ou H.264).',
  source: 'De onde o lançamento veio: BD, WEB, TV ou DVD.',
  seeders: 'Quantos seeders o torrent tinha no momento da busca.',
  trusted: 'Lançamentos de grupos marcados como confiáveis.',
  category: 'A categoria do lançamento no indexador, em inglês ou não.',
  size: 'Bônus por caber no limite de tamanho e a perda por ultrapassá-lo.',
  group: 'Bônus por lançamento do grupo preferido.',
};

const GENERIC_GROUP_SUBTITLE =
  'O que o título bruto revela sobre este critério; o primeiro valor que casar vale os pontos.';

const groupSubtitle = (key: string): string => GROUP_SUBTITLES[key] ?? GENERIC_GROUP_SUBTITLE;

const TABS = [
  { id: 'attributes', label: '1. Atributos' },
  { id: 'titles', label: '2. Títulos' },
  { id: 'limits', label: '3. Tamanho e idioma' },
  { id: 'preview', label: '4. Prévia' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const tabLabelOf = (id: TabId): string => TABS.find((item) => item.id === id)?.label ?? id;

const countLabel = (count: number): string =>
  count === 1 ? '1 lançamento' : `${count} lançamentos`;

const errorList = (error: unknown): string[] => {
  if (error instanceof ScoringRequestError) {
    return error.errors.map((entry) => scoringErrorLabel(entry));
  }
  return [error instanceof Error ? error.message : 'Não foi possível concluir a ação.'];
};

interface FormProfile extends ScoringProfile {
  weights: ScoringProfile['weights'];
}

const isDirty = (saved: ScoringProfile, current: ScoringProfile): boolean =>
  Object.keys(seriesProfilePatch(cleanProfile(saved), cleanProfile(current))).length > 0;

/**
 * The preview table: one line per approved release, in download order — row 0 is what the
 * automatic download would take. `Título` links to the torrent page in a new tab when the indexer
 * gave one, and a pack row names the file it would fetch right under the title.
 */
const PREVIEW_COLUMNS: DataTableColumn<ScoringPreviewRow>[] = [
  {
    key: 'title',
    header: 'Título',
    render: (row) => (
      <div style={{ display: 'grid', gap: 2 }}>
        {row.url === null ? (
          <span>{row.title}</span>
        ) : (
          <a className="app-link" href={row.url} target="_blank" rel="noopener noreferrer">
            {row.title}
          </a>
        )}
        {row.isPack && row.file !== null ? (
          <span className="ui-form-hint" style={{ overflowWrap: 'anywhere' }}>
            {row.file}
          </span>
        ) : null}
      </div>
    ),
  },
  { key: 'score', header: 'Pontos', render: (row) => row.score, align: 'right' },
  {
    key: 'reasons',
    header: 'Motivos',
    render: (row) => <span className="ui-form-hint">{row.reasons.slice(0, 3).join(' · ')}</span>,
  },
];

/**
 * One attribute group: a `Section` describing what it scores and a `ListCard` with one stepper
 * per effective value. The API names the weight key of every configurable value (`key`), so a
 * resolution added on `/scoring` renders and edits here without a code change. A value that
 * carries no key (`trusted`, `category`, `size`, `group`) keeps its reported weight and is pinned
 * there: `min` and `max` collapse onto it, so every stepper gesture clamps back to the same number
 * instead of silently editing a weight the API does not read.
 */
const AttributeGroupSection = ({
  group,
  profile,
  onChange,
}: {
  group: ScoringAttributeGroup;
  profile: FormProfile;
  onChange: (key: string, value: number) => void;
}): ReactElement => (
  <Section title={group.label} subtitle={groupSubtitle(group.key)}>
    <ListCard>
      {group.values.map((entry, index) => {
        const key = entry.key;
        const stored = key === null ? undefined : profile.weights[key];
        const weight = stored ?? entry.weight;
        const muted = entry.count === 0;

        return (
          <ListRow
            key={`${group.key}:${entry.value}`}
            borderBottom={index < group.values.length - 1}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 132px',
              alignItems: 'center',
              gap: 12,
              opacity: muted ? 0.55 : 1,
            }}
          >
            <span style={{ display: 'grid', gap: 2 }}>
              <span className="ui-card-title">{entry.label}</span>
              <span className={muted ? 'ui-form-hint' : undefined} data-empty={muted || undefined}>
                {countLabel(entry.count)}
              </span>
            </span>
            <NumberStepper
              ariaLabel={`Peso de ${group.label} para ${entry.label}`}
              min={key === null ? weight : -100}
              max={key === null ? weight : 100}
              step={1}
              value={weight}
              onChange={(value) => {
                if (key !== null) onChange(key, value);
              }}
            />
          </ListRow>
        );
      })}
    </ListCard>
  </Section>
);

const SOURCE_TITLES: Record<ScoringProfileSource, string> = {
  series: 'Esta série tem regras próprias',
  global: 'Usando as regras globais',
  defaults: 'Usando as regras padrão',
};

const SOURCE_DESCRIPTIONS: Record<ScoringProfileSource, string> = {
  series:
    'As regras abaixo substituem as globais só nesta série; o que não foi alterado continua vindo do perfil global.',
  global: 'Esta série segue o perfil global; qualquer alteração aqui cria um perfil próprio.',
  defaults:
    'Nenhum perfil global foi salvo: esta série segue os padrões do sistema até alguém editar as regras globais.',
};

/**
 * Where the numbers come from, above the tabs. A series override gets the reset button; every
 * layer links to `/scoring`, because the value sets can only be changed there.
 */
const SourceBanner = ({
  source,
  onReset,
  busy,
}: {
  source: ScoringProfileSource;
  onReset: () => void;
  busy: boolean;
}): ReactElement => (
  <Alert
    tone={source === 'series' ? 'warning' : 'info'}
    title={SOURCE_TITLES[source]}
    action={
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {source === 'series' ? (
          <Button variant="secondary" size="sm" onClick={onReset} disabled={busy}>
            Voltar às regras globais
          </Button>
        ) : null}
        <Link className="app-link" to="/scoring">
          Editar regras globais
        </Link>
      </div>
    }
  >
    {SOURCE_DESCRIPTIONS[source]}
  </Alert>
);

/** The value sets are global; this tab can only tune their weights for one series. */
const GlobalValuesNote = (): ReactElement => (
  <Alert tone="neutral" title="Os valores e os padrões são globais">
    Esta tela só ajusta quanto cada valor vale nesta série. Adicionar, remover ou mudar um padrão
    vale para todas as séries e fica nas{' '}
    <Link className="app-link" to="/scoring">
      regras globais
    </Link>
    .
  </Alert>
);

/** The five title lists, one `FormField` each, in the order the API documents them. */
const TitlesPanel = ({
  profile,
  onChange,
}: {
  profile: FormProfile;
  onChange: (key: (typeof LIST_FIELDS)[number]['key'], raw: string) => void;
}): ReactElement => (
  <Section
    title="Listas de termos"
    subtitle="Uma entrada por linha; o texto é procurado no título de cada lançamento."
  >
    <div style={{ display: 'grid', gap: 14 }}>
      {LIST_FIELDS.map((field) => (
        <FormField key={field.key} label={field.label} hint={field.explanation}>
          <Textarea
            rows={6}
            aria-label={field.label}
            value={profile[field.key].join('\n')}
            onChange={(event) => onChange(field.key, event.target.value)}
          />
        </FormField>
      ))}
    </div>
  </Section>
);

/** Size ceiling and PT-BR preference — the two rules that are not per-attribute. */
const LimitsPanel = ({
  profile,
  onChange,
}: {
  profile: FormProfile;
  onChange: (patch: Partial<ScoringProfile>) => void;
}): ReactElement => (
  <Section
    title="Limite e idioma"
    subtitle="Regras fixas, aplicadas a todos os lançamentos desta série."
  >
    <div style={{ display: 'grid', gap: 14, maxWidth: 420 }}>
      <FormField
        label="Tamanho máximo (GiB)"
        hint="Acima deste tamanho o lançamento perde pontos; vazio desliga o limite."
      >
        <TextInput
          type="number"
          min={0}
          step={0.1}
          value={profile.maxSizeGb ?? ''}
          onChange={(event) => {
            const raw = event.target.value;
            onChange({ maxSizeGb: raw === '' ? undefined : Number(raw) });
          }}
        />
      </FormField>

      <Switch
        label="Preferir PT-BR"
        description="Lançamentos com legendas em PT-BR ganham o peso de legendas da etapa 1."
        checked={profile.preferPtbr}
        onChange={(checked) => onChange({ preferPtbr: checked })}
      />
    </div>
  </Section>
);

/** What the pending edit would download for the episode; filled by the debounced preview. */
const PreviewPanel = ({
  releaseCount,
  preview,
  previewing,
}: {
  releaseCount: number;
  preview: ScoringPreviewDTO | null;
  previewing: boolean;
}): ReactElement => (
  <Section
    title="Prévia"
    subtitle="O que as regras acima baixariam. Download automático pega a primeira linha desta lista."
  >
    {releaseCount === 0 ? (
      <EmptyState
        title="Sem lançamentos armazenados"
        description="Atualize a lista de lançamentos desta série primeiro; a prévia precisa de linhas reais para pontuar."
      />
    ) : preview !== null && preview.approvedCount === 0 ? (
      <EmptyState
        title="Nenhum lançamento aprovado"
        description="Com estas regras nada seria baixado para este episódio: o download automático responderia `no_release`."
      />
    ) : preview !== null ? (
      <DataTable
        ariaLabel="Prévia da pontuação"
        columns={PREVIEW_COLUMNS}
        rows={preview.rows}
        rowKey={(row) => String(row.id)}
      />
    ) : (
      <div className="ui-card-subtitle">
        {previewing ? 'Calculando a prévia…' : 'Edite uma regra para ver a prévia.'}
      </div>
    )}
  </Section>
);

export function ScoringPage(): ReactElement {
  const params = useParams<{ id: string }>();
  const navigate = useNavigate();
  const seriesId = Number(params.id ?? '');
  const validId = Number.isInteger(seriesId) && seriesId > 0;

  const [data, setData] = useState<ScoringDTO | null>(null);
  const [profile, setProfile] = useState<FormProfile | null>(null);
  const [savedProfile, setSavedProfile] = useState<ScoringProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [success, setSuccess] = useState<string | null>(null);
  const [preview, setPreview] = useState<ScoringPreviewDTO | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [tab, setTab] = useState<TabId>('attributes');

  const load = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!validId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const dto = await fetchScoring(seriesId, signal === undefined ? {} : { signal });
        setData(dto);
        setProfile(dto.profile);
        setSavedProfile(dto.profile);
        setPreview(null);
      } catch (error) {
        if (signal?.aborted !== true) setLoadError(errorList(error)[0] ?? 'Erro ao carregar');
      } finally {
        if (signal?.aborted !== true) setLoading(false);
      }
    },
    [seriesId, validId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Preview after any edit, debounced. Nothing is sent while the form matches the saved profile.
  useEffect(() => {
    if (data === null || profile === null || savedProfile === null) return;
    if (data.releaseCount === 0) return;
    if (!isDirty(savedProfile, profile)) return;

    const controller = new AbortController();
    setPreviewing(true);
    const timer = setTimeout(() => {
      const patch = seriesProfilePatch(cleanProfile(savedProfile), cleanProfile(profile));
      void previewScoring(seriesId, patch, {}, { signal: controller.signal })
        .then((dto) => {
          if (!controller.signal.aborted) setPreview(dto);
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setErrors(errorList(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewing(false);
        });
    }, 300);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [data, profile, savedProfile, seriesId]);

  const updateWeight = useCallback((key: string, value: number): void => {
    setProfile((current) =>
      current === null ? current : { ...current, weights: { ...current.weights, [key]: value } },
    );
  }, []);

  const updateList = useCallback((key: (typeof LIST_FIELDS)[number]['key'], raw: string): void => {
    setProfile((current) => (current === null ? current : { ...current, [key]: raw.split('\n') }));
  }, []);

  const updateProfile = useCallback((patch: Partial<ScoringProfile>): void => {
    setProfile((current) => (current === null ? current : { ...current, ...patch }));
  }, []);

  const persist = useCallback(
    async (candidate: ScoringProfile): Promise<void> => {
      setSaving(true);
      setErrors([]);
      setSuccess(null);
      try {
        const clean = cleanProfile(candidate);
        const patch = seriesProfilePatch(cleanProfile(savedProfile ?? clean), clean);
        const dto = await saveScoring(seriesId, patch);
        setData(dto);
        setProfile(dto.profile);
        setSavedProfile(dto.profile);
        setPreview(null);
        setSuccess('Regras salvas.');
      } catch (error) {
        setErrors(errorList(error));
      } finally {
        setSaving(false);
      }
    },
    [savedProfile, seriesId],
  );

  const handleSave = useCallback((): void => {
    if (profile === null) return;
    void persist(profile);
  }, [persist, profile]);

  /**
   * "Restaurar padrão" on this screen means "back to the global rules": the series row is deleted
   * and the inherited profile is loaded again, instead of PATCHing the default numbers into it.
   */
  const handleReset = useCallback((): void => {
    setSaving(true);
    setErrors([]);
    setSuccess(null);
    void resetSeriesScoring(seriesId)
      .then(async () => {
        await load();
        setSuccess('Regras globais aplicadas.');
      })
      .catch((error: unknown) => {
        setErrors(errorList(error));
      })
      .finally(() => {
        setSaving(false);
      });
  }, [load, seriesId]);

  const handleDiscard = useCallback((): void => {
    if (savedProfile === null) return;
    setProfile(savedProfile);
    setErrors([]);
    setSuccess(null);
    setPreview(null);
  }, [savedProfile]);

  const groups = useMemo(() => data?.attributes ?? [], [data]);

  if (!validId) {
    return (
      <EmptyState
        title="Série não encontrada"
        description="O identificador na URL não é válido."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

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

  const sourceText =
    data.source === 'series'
      ? 'Perfil próprio salvo para esta série.'
      : data.source === 'global'
        ? 'Usando as regras globais.'
        : data.source === 'defaults'
          ? 'Usando o padrão do sistema.'
          : data.stored
            ? 'Perfil próprio salvo para esta série.'
            : 'Usando o padrão do sistema.';

  const subtitle = [
    data.releaseCount === 1
      ? '1 lançamento armazenado alimenta a prévia.'
      : `${data.releaseCount} lançamentos armazenados alimentam a prévia.`,
    sourceText,
    ...(dirty ? ['Há alterações não salvas.'] : []),
  ].join(' ');

  return (
    <section className="scoring-page" style={{ display: 'grid', gap: 16 }}>
      <PageHeader
        title="Regras de pontuação"
        subtitle={subtitle}
        onBack={() => navigate(`/series/${seriesId}`)}
        backLabel="Voltar para a série"
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? 'Salvando…' : 'Salvar'}
            </Button>
            <Button variant="secondary" onClick={handleReset} disabled={saving}>
              Restaurar padrão
            </Button>
            <Button variant="secondary" onClick={handleDiscard} disabled={saving || !dirty}>
              Descartar
            </Button>
          </div>
        }
      />

      {success !== null ? (
        <Alert tone="success" title="Regras salvas">
          {success}
        </Alert>
      ) : null}

      {errors.length > 0 ? (
        <Alert tone="danger" title="Não foi possível salvar as regras">
          <ul style={{ display: 'grid', gap: 2 }}>
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {data.source !== undefined ? (
        <SourceBanner source={data.source} onReset={handleReset} busy={saving} />
      ) : null}

      <Tabs
        items={[...TABS]}
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        ariaLabel="Grupos de regras"
      />

      <div role="tabpanel" aria-label={tabLabelOf(tab)} style={{ display: 'grid', gap: 16 }}>
        {tab === 'attributes' ? (
          <div style={{ display: 'grid', gap: 12 }}>
            <GlobalValuesNote />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                gap: 12,
                alignItems: 'start',
              }}
            >
              {groups.map((group) => (
                <AttributeGroupSection
                  key={group.key}
                  group={group}
                  profile={profile}
                  onChange={updateWeight}
                />
              ))}
            </div>
          </div>
        ) : null}

        {tab === 'titles' ? <TitlesPanel profile={profile} onChange={updateList} /> : null}

        {tab === 'limits' ? <LimitsPanel profile={profile} onChange={updateProfile} /> : null}

        {tab === 'preview' ? (
          <PreviewPanel
            releaseCount={data.releaseCount}
            preview={preview}
            previewing={previewing}
          />
        ) : null}
      </div>
    </section>
  );
}
