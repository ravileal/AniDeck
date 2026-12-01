import { useCallback, useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  cleanProfile,
  fetchGlobalScoring,
  profilePatch,
  resetGlobalScoring,
  saveGlobalScoring,
} from '../../api/scoring';
import type { ScoringDTO, ScoringProfile } from '../../api/scoring';
import { criteriaLabelsOf, errorList } from './copy';
import { toForm } from './form';
import type { FormProfile } from './types';

/**
 * The stored document and the form's copy of it, plus the three header verbs.
 *
 * A save never edits the form in place: the PATCH answer is the new saved profile *and* the new
 * form, so the dirty flag and the weight keys come from one source. A no-op save answers
 * "Nenhuma alteração para salvar." instead of sending an empty patch.
 */
export interface ScoringDoc {
  data: ScoringDTO | null;
  profile: FormProfile | null;
  savedProfile: ScoringProfile | null;
  /** The form setter, handed to the editor hooks so every edit stays a functional update. */
  setProfile: Dispatch<SetStateAction<FormProfile | null>>;
  loading: boolean;
  loadError: string | null;
  saving: boolean;
  errors: string[];
  errorTitle: string;
  success: string | null;
  save: () => void;
  restore: () => void;
  discard: () => void;
  reload: () => void;
}

export function useScoringDoc(): ScoringDoc {
  const [data, setData] = useState<ScoringDTO | null>(null);
  const [profile, setProfile] = useState<FormProfile | null>(null);
  const [savedProfile, setSavedProfile] = useState<ScoringProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [errorTitle, setErrorTitle] = useState('Não foi possível salvar as regras');
  const [success, setSuccess] = useState<string | null>(null);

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

  const save = useCallback((): void => {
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
        setSuccess('Regras salvas.');
      })
      .catch((error: unknown) => {
        setErrorTitle('Não foi possível salvar as regras');
        setErrors(errorList(error, criteriaLabelsOf(profile)));
      })
      .finally(() => setSaving(false));
  }, [applyDto, profile, savedProfile]);

  const restore = useCallback((): void => {
    setSaving(true);
    setErrors([]);
    setSuccess(null);
    void resetGlobalScoring()
      .then(() => fetchGlobalScoring())
      .then((dto) => {
        applyDto(dto);
        setSuccess('Regras restauradas para o padrão.');
      })
      .catch((error: unknown) => {
        setErrorTitle('Não foi possível restaurar o padrão');
        setErrors(errorList(error));
      })
      .finally(() => setSaving(false));
  }, [applyDto]);

  const discard = useCallback((): void => {
    setSaving(true);
    setErrors([]);
    setSuccess(null);
    void fetchGlobalScoring()
      .then((dto) => {
        applyDto(dto);
        setSuccess('Alterações descartadas.');
      })
      .catch((error: unknown) => {
        setErrorTitle('Não foi possível recarregar as regras');
        setErrors(errorList(error));
      })
      .finally(() => setSaving(false));
  }, [applyDto]);

  const reload = useCallback((): void => void load(), [load]);

  return {
    data,
    profile,
    savedProfile,
    setProfile,
    loading,
    loadError,
    saving,
    errors,
    errorTitle,
    success,
    save,
    restore,
    discard,
    reload,
  };
}
