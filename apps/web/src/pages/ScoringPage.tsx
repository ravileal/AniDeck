import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, Card, EmptyState, Section, Skeleton } from '@ravileal/ui';
import { Link, useParams } from 'react-router-dom';
import {
  ScoringRequestError,
  cleanProfile,
  fetchScoring,
  previewScoring,
  profilePatch,
  saveScoring,
  scoringErrorLabel,
  weightKeyFor,
} from '../api/scoring';
import type {
  ReleaseVerdict,
  ScoringAttributeGroup,
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringProfile,
  ScoringProfilePatch,
  WeightKey,
} from '../api/scoring';

/**
 * `/series/:id/scoring` — the scoring rules editor (task T9.11).
 *
 * Four sections: the attributes the stored releases actually carry (with their editable point
 * values), the five title lists + size/PT-BR rules, a debounced preview of what an edit would do to
 * the stored rows, and the save/restore/discard actions. Every label is PT-BR; nothing here scores
 * a release itself — the API is the single source of truth.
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

const VERDICT_LABELS: Record<ReleaseVerdict, string> = {
  accepted: 'Aprovado',
  rejected: 'Rejeitado',
  unsure: 'Em dúvida',
};

const countLabel = (count: number): string =>
  count === 1 ? '1 lançamento' : `${count} lançamentos`;

const errorList = (error: unknown): string[] => {
  if (error instanceof ScoringRequestError) return error.errors.map(scoringErrorLabel);
  return [error instanceof Error ? error.message : 'Não foi possível concluir a ação.'];
};

interface FormProfile extends ScoringProfile {
  weights: ScoringProfile['weights'];
}

const isDirty = (saved: ScoringProfile, current: ScoringProfile): boolean =>
  Object.keys(profilePatch(cleanProfile(saved), cleanProfile(current))).length > 0;

const AttributeGroupBlock = ({
  group,
  profile,
  onChange,
}: {
  group: ScoringAttributeGroup;
  profile: FormProfile;
  onChange: (key: WeightKey, value: number) => void;
}): ReactElement => (
  <div
    className="scoring-attributes-group"
    style={{
      border: '1px solid var(--ui-border, #d0d7de)',
      borderRadius: 8,
      padding: 12,
      flex: '1 1 260px',
      minWidth: 240,
    }}
  >
    <h4 style={{ margin: '0 0 8px', fontSize: 15 }}>{group.label}</h4>
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
      {group.values.map((entry) => {
        const key = weightKeyFor(group.key, entry.value);
        const weight = key === null ? entry.weight : profile.weights[key];
        const muted = entry.count === 0;

        return (
          <li
            key={`${group.key}:${entry.value}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              color: muted ? 'var(--muted)' : undefined,
            }}
          >
            <span style={{ flex: 1, minWidth: 100 }}>{entry.label}</span>
            <span style={{ fontSize: 12 }}>{countLabel(entry.count)}</span>
            <input
              type="number"
              min={-100}
              max={100}
              step={1}
              value={weight}
              disabled={key === null}
              aria-label={`Peso de ${group.label} para ${entry.label}`}
              onChange={(event) => {
                if (key === null) return;
                onChange(key, Number(event.target.value));
              }}
              style={{ width: 72 }}
            />
          </li>
        );
      })}
    </ul>
  </div>
);

const PreviewTable = ({ preview }: { preview: ScoringPreviewDTO }): ReactElement => (
  <table aria-label="Prévia da pontuação" style={{ width: '100%', borderCollapse: 'collapse' }}>
    <thead>
      <tr>
        <th style={{ textAlign: 'left', padding: 4 }}>Lançamento</th>
        <th style={{ textAlign: 'left', padding: 4 }}>Pontos</th>
        <th style={{ textAlign: 'left', padding: 4 }}>Veredito</th>
        <th style={{ textAlign: 'left', padding: 4 }}>Motivos</th>
      </tr>
    </thead>
    <tbody>
      {preview.rows.map((row) => (
        <tr key={row.id}>
          <td style={{ padding: 4 }}>{row.title}</td>
          <td style={{ padding: 4, whiteSpace: 'nowrap' }}>
            {row.oldScore} → {row.newScore}
          </td>
          <td style={{ padding: 4, whiteSpace: 'nowrap' }}>
            {VERDICT_LABELS[row.oldVerdict]} → {VERDICT_LABELS[row.newVerdict]}
          </td>
          <td style={{ padding: 4, color: 'var(--muted)', fontSize: 12 }}>
            {row.reasons.slice(0, 3).join(' · ')}
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

export function ScoringPage(): ReactElement {
  const params = useParams<{ id: string }>();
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
      void previewScoring(seriesId, cleanProfile(profile), {}, { signal: controller.signal })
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

  const updateWeight = useCallback((key: WeightKey, value: number): void => {
    setProfile((current) =>
      current === null ? current : { ...current, weights: { ...current.weights, [key]: value } },
    );
  }, []);

  const updateList = useCallback((key: (typeof LIST_FIELDS)[number]['key'], raw: string): void => {
    setProfile((current) => (current === null ? current : { ...current, [key]: raw.split('\n') }));
  }, []);

  const persist = useCallback(
    async (candidate: ScoringProfile, explicitPatch?: ScoringProfilePatch): Promise<void> => {
      setSaving(true);
      setErrors([]);
      setSuccess(null);
      try {
        const clean = cleanProfile(candidate);
        const patch =
          explicitPatch === undefined
            ? profilePatch(cleanProfile(savedProfile ?? clean), clean)
            : explicitPatch;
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

  const handleRestore = useCallback((): void => {
    if (data === null) return;
    setProfile(data.defaults);
    void persist(data.defaults, cleanProfile(data.defaults));
  }, [data, persist]);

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

  return (
    <section className="scoring-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card padding="md">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Link className="app-link" to={`/series/${seriesId}`}>
            ← Voltar para a série
          </Link>
          <h2 style={{ margin: 0, fontSize: 24 }}>Regras de pontuação</h2>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
            {data.releaseCount === 1
              ? '1 lançamento armazenado alimenta a prévia.'
              : `${data.releaseCount} lançamentos armazenados alimentam a prévia.`}
            {data.stored
              ? ' Perfil próprio salvo para esta série.'
              : ' Usando o padrão do sistema.'}
          </p>
        </div>
      </Card>

      <Section
        title="Atributos disponíveis"
        subtitle="O que os lançamentos armazenados realmente têm e quanto cada valor vale."
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          {groups.map((group) => (
            <AttributeGroupBlock
              key={group.key}
              group={group}
              profile={profile}
              onChange={updateWeight}
            />
          ))}
        </div>
      </Section>

      <Section
        title="Regras"
        subtitle="Listas de termos do título, limite de tamanho e preferência por PT-BR."
      >
        <div style={{ display: 'grid', gap: 14 }}>
          {LIST_FIELDS.map((field) => (
            <label key={field.key} style={{ display: 'grid', gap: 4 }}>
              <span style={{ fontWeight: 600 }}>{field.label}</span>
              <span style={{ color: 'var(--muted)', fontSize: 12 }}>{field.explanation}</span>
              <textarea
                aria-label={field.label}
                value={profile[field.key].join('\n')}
                onChange={(event) => updateList(field.key, event.target.value)}
                rows={4}
                style={{ width: '100%', fontFamily: 'inherit' }}
              />
            </label>
          ))}

          <label style={{ display: 'grid', gap: 4, maxWidth: 240 }}>
            <span style={{ fontWeight: 600 }}>Tamanho máximo (GiB)</span>
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>
              Acima deste tamanho o lançamento perde pontos; vazio desliga o limite.
            </span>
            <input
              type="number"
              min={0}
              step="0.1"
              aria-label="Tamanho máximo (GiB)"
              value={profile.maxSizeGb ?? ''}
              onChange={(event) => {
                const raw = event.target.value;
                setProfile((current) =>
                  current === null
                    ? current
                    : {
                        ...current,
                        maxSizeGb: raw === '' ? undefined : Number(raw),
                      },
                );
              }}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={profile.preferPtbr}
              onChange={(event) =>
                setProfile((current) =>
                  current === null ? current : { ...current, preferPtbr: event.target.checked },
                )
              }
            />
            <span>Preferir PT-BR</span>
          </label>
        </div>
      </Section>

      <Section
        title="Prévia"
        subtitle="O que muda nos lançamentos armazenados com as regras acima."
      >
        {data.releaseCount === 0 ? (
          <EmptyState
            title="Sem lançamentos armazenados"
            description="Atualize a lista de lançamentos desta série primeiro; a prévia precisa de linhas reais para comparar."
          />
        ) : preview !== null ? (
          <div style={{ display: 'grid', gap: 10 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>
              {preview.changedScore} de {preview.releaseCount} scores mudam,{' '}
              {preview.changedVerdict} vereditos mudam
            </p>
            <PreviewTable preview={preview} />
          </div>
        ) : (
          <p style={{ margin: 0, color: 'var(--muted)' }}>
            {previewing ? 'Calculando a prévia…' : 'Edite uma regra para ver a prévia.'}
          </p>
        )}
      </Section>

      <Section title="Ações" subtitle={dirty ? 'Há alterações não salvas.' : 'Tudo salvo.'}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? 'Salvando…' : 'Salvar'}
          </Button>
          <Button variant="secondary" onClick={handleRestore} disabled={saving}>
            Restaurar padrão
          </Button>
          <Button variant="secondary" onClick={handleDiscard} disabled={saving || !dirty}>
            Descartar
          </Button>
        </div>

        {success !== null ? (
          <div style={{ marginTop: 10 }}>
            <Alert tone="success" title="Regras salvas">
              {success}
            </Alert>
          </div>
        ) : null}

        {errors.length > 0 ? (
          <div style={{ marginTop: 10 }}>
            <Alert tone="danger" title="Não foi possível salvar as regras">
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </Alert>
          </div>
        ) : null}
      </Section>
    </section>
  );
}
