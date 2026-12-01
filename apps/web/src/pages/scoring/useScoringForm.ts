import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  cleanProfile,
  fetchScoring,
  previewScoring,
  resetSeriesScoring,
  saveScoring,
  seriesProfilePatch,
} from '../../api/scoring';
import type {
  ScoringAttributeGroup,
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringProfile,
} from '../../api/scoring';
import { errorList } from './copy';
import type { FormProfile, ListKey } from './copy';

/** How long the form waits after the last edit before it asks the API for a new preview. */
const PREVIEW_DEBOUNCE_MS = 300;

/**
 * The per-series rules form: the read, the debounced preview, the dirty verdict and the three
 * header actions. The page below only draws it.
 *
 * A series stores only what it changes, so both the preview and the save send
 * `seriesProfilePatch(saved, current)` — never the whole profile. That is also what makes
 * "Descartar" safe: the saved profile is kept as the form state's reference point.
 *
 * The state is four atoms, not eight: the profile triple (`data`, `profile`, `savedProfile`), the
 * read (in flight or failed), the write (saving, with its own errors and success line) and the
 * preview. Grouping them is what keeps the three verbs below to one transition each — a save
 * clears the previous errors and success line in the same update that starts it.
 */

/** `true` when the form differs from the profile the API last answered. */
export const isDirty = (saved: ScoringProfile, current: ScoringProfile): boolean =>
  Object.keys(seriesProfilePatch(cleanProfile(saved), cleanProfile(current))).length > 0;

/** The read's two facts: it is either in flight, or it failed with one line for the screen. */
interface ReadState {
  loading: boolean;
  error: string | null;
}

/** The write's three facts, cleared together when a new save starts. */
interface WriteState {
  saving: boolean;
  errors: string[];
  success: string | null;
}

const IDLE_WRITE: WriteState = { saving: false, errors: [], success: null };

export interface ScoringForm {
  seriesId: number;
  validId: boolean;
  data: ScoringDTO | null;
  profile: FormProfile | null;
  savedProfile: ScoringProfile | null;
  groups: readonly ScoringAttributeGroup[];
  loading: boolean;
  loadError: string | null;
  saving: boolean;
  errors: string[];
  success: string | null;
  preview: ScoringPreviewDTO | null;
  previewing: boolean;
  dirty: boolean;
  reload: () => void;
  save: () => void;
  reset: () => void;
  discard: () => void;
  editWeight: (key: string, value: number) => void;
  editList: (key: ListKey, raw: string) => void;
  editProfile: (patch: Partial<ScoringProfile>) => void;
}

export const useScoringForm = (): ScoringForm => {
  const params = useParams<{ id: string }>();
  const seriesId = Number(params.id ?? '');
  const validId = Number.isInteger(seriesId) && seriesId > 0;

  const [data, setData] = useState<ScoringDTO | null>(null);
  const [profile, setProfile] = useState<FormProfile | null>(null);
  const [savedProfile, setSavedProfile] = useState<ScoringProfile | null>(null);
  const [read, setRead] = useState<ReadState>({ loading: true, error: null });
  const [write, setWrite] = useState<WriteState>(IDLE_WRITE);
  const [preview, setPreview] = useState<ScoringPreviewDTO | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!validId) {
        setRead({ loading: false, error: null });
        return;
      }
      setRead({ loading: true, error: null });
      try {
        const dto = await fetchScoring(seriesId, signal === undefined ? {} : { signal });
        if (signal?.aborted === true) return;
        setData(dto);
        setProfile(dto.profile);
        setSavedProfile(dto.profile);
        setPreview(null);
        setRead({ loading: false, error: null });
      } catch (error) {
        if (signal?.aborted !== true) {
          setRead({ loading: false, error: errorList(error)[0] ?? 'Erro ao carregar' });
        }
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
          if (!controller.signal.aborted) {
            setWrite((current) => ({ ...current, errors: errorList(error) }));
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewing(false);
        });
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [data, profile, savedProfile, seriesId]);

  const editWeight = useCallback((key: string, value: number): void => {
    setProfile((current) =>
      current === null ? current : { ...current, weights: { ...current.weights, [key]: value } },
    );
  }, []);

  const editList = useCallback((key: ListKey, raw: string): void => {
    setProfile((current) => (current === null ? current : { ...current, [key]: raw.split('\n') }));
  }, []);

  const editProfile = useCallback((patch: Partial<ScoringProfile>): void => {
    setProfile((current) => (current === null ? current : { ...current, ...patch }));
  }, []);

  const persist = useCallback(
    async (candidate: ScoringProfile): Promise<void> => {
      setWrite({ saving: true, errors: [], success: null });
      try {
        const clean = cleanProfile(candidate);
        const patch = seriesProfilePatch(cleanProfile(savedProfile ?? clean), clean);
        const dto = await saveScoring(seriesId, patch);
        setData(dto);
        setProfile(dto.profile);
        setSavedProfile(dto.profile);
        setPreview(null);
        setWrite({ saving: false, errors: [], success: 'Regras salvas.' });
      } catch (error) {
        setWrite({ saving: false, errors: errorList(error), success: null });
      }
    },
    [savedProfile, seriesId],
  );

  const save = useCallback((): void => {
    if (profile === null) return;
    void persist(profile);
  }, [persist, profile]);

  /**
   * "Restaurar padrão" on this screen means "back to the global rules": the series row is deleted
   * and the inherited profile is loaded again, instead of PATCHing the default numbers into it.
   */
  const reset = useCallback((): void => {
    setWrite({ saving: true, errors: [], success: null });
    void resetSeriesScoring(seriesId)
      .then(async () => {
        await load();
        setWrite({ saving: false, errors: [], success: 'Regras globais aplicadas.' });
      })
      .catch((error: unknown) => {
        setWrite({ saving: false, errors: errorList(error), success: null });
      });
  }, [load, seriesId]);

  const discard = useCallback((): void => {
    if (savedProfile === null) return;
    setProfile(savedProfile);
    setWrite((current) => ({ ...current, errors: [], success: null }));
    setPreview(null);
  }, [savedProfile]);

  const reload = useCallback((): void => {
    void load();
  }, [load]);

  const groups = useMemo(() => data?.attributes ?? [], [data]);
  const dirty = savedProfile !== null && profile !== null && isDirty(savedProfile, profile);

  return {
    seriesId,
    validId,
    data,
    profile,
    savedProfile,
    groups,
    loading: read.loading,
    loadError: read.error,
    saving: write.saving,
    errors: write.errors,
    success: write.success,
    preview,
    previewing,
    dirty,
    reload,
    save,
    reset,
    discard,
    editWeight,
    editList,
    editProfile,
  };
};
