import { Suspense, lazy, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { downloadBackup, importBackup, type ImportReport } from '../lib/backup';
import { Card, Label, Screen } from '../components/Layout';
import { InventoryEditor } from '../components/InventoryEditor';
import { ThemePicker } from '../components/ThemePicker';
import { AiInstructionsEditor, ModelKeyEditor } from '../components/ModelKeyEditor';
import { CoachMemory } from '../components/CoachMemory';
import { TrainingPrefsEditor } from '../components/TrainingPrefsEditor';
import { NutritionSync } from '../components/NutritionSync';
import { ExerciseLibraryCard } from '../components/ExerciseLibrary';
import { clearFreeDb, fetchAndStoreFreeDb, mappedIds, type EnrichReport } from '../lib/freeDb';
import { EXERCISES } from '../db/seed/exercises';

// The Food half's settings (goals and daily burn, weight markers, food backup, account).
const FoodApp = lazy(() => import('../food/FoodApp.jsx'));

export function SettingsScreen() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [enrich, setEnrich] = useState<EnrichReport | null>(null);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [enriching, setEnriching] = useState(false);

  const counts = useLiveQuery(
    async () => ({
      exercise: await db.exercise.count(),
      session: await db.session.count(),
      setLog: await db.setLog.count(),
      bodyWeight: await db.sharedBodyWeight.count(),
      activity: await db.sharedActivity.count(),
      freeDb: await db.freeDbCache.count(),
    }),
    [],
    undefined,
  );

  const handleFile = async (file: File) => {
    setBusy(true);
    setError(null);
    setReport(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      setReport(await importBackup(parsed));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const runEnrich = async () => {
    setEnriching(true);
    setEnrichError(null);
    try {
      setEnrich(await fetchAndStoreFreeDb());
    } catch (cause) {
      setEnrichError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setEnriching(false);
    }
  };

  const row = (label: string, value: string) => (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <Label>{label}</Label>
      <span className="text-[14px] font-medium">{value}</span>
    </div>
  );

  return (
    <Screen title="Settings">
      <ThemePicker />

      {/* Food: the Nutrition app's settings, merged in. Appearance is the theme
          picker above, for both halves. */}
      <Card title="Food" className="mt-3" collapsible summary="goals, daily burn, weight markers, food backup, account">
        <Suspense fallback={<Label>--</Label>}>
          <FoodApp view="settings" />
        </Suspense>
      </Card>

      <div className="mt-3">
        <ExerciseLibraryCard />
      </div>

      <div className="mt-3">
        <TrainingPrefsEditor />
      </div>

      <div className="mt-3">
        <InventoryEditor />
      </div>

      <div className="mt-3">
        <NutritionSync />
      </div>

      <div className="mt-3">
        <ModelKeyEditor />
      </div>

      <div className="mt-3">
        <AiInstructionsEditor />
      </div>

      <div className="mt-3">
        <CoachMemory />
      </div>

      <Card title="Backup" className="mt-3" collapsible summary="import or export the training data">
        <p className="text-[13px] text-text-dim">
          Exports the training data. Import also reads the nutrition app's older combined
          files, and never duplicates or deletes — so re-importing is safe.
        </p>

        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleFile(file);
          }}
        />

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
            className="h-11 flex-1 rounded-full bg-cta font-semibold text-bg disabled:bg-surface-2 disabled:text-text-faint"
          >
            {busy ? 'Importing…' : 'Import backup'}
          </button>
          <button
            type="button"
            onClick={() => void downloadBackup()}
            className="h-11 flex-1 rounded-full bg-surface-2 font-medium"
          >
            Export backup
          </button>
        </div>

        {error && (
          <p className="mt-3 text-[13px] font-medium" style={{ color: 'var(--color-rir-1)' }}>
            {error}
          </p>
        )}

        {report && (
          <div className="mt-3 rounded-xl bg-surface-2 p-3">
            <p className="text-[13px] font-semibold">
              Imported a version {report.sourceVersion || '?'} file
            </p>
            <div className="mt-1.5">
              {Object.entries(report.counts)
                .filter(([, n]) => n > 0)
                .map(([table, n]) => (
                  <div key={table} className="flex justify-between gap-3">
                    <Label>{table}</Label>
                    <span className="text-[13px] font-medium">{n}</span>
                  </div>
                ))}
              {Object.values(report.counts).every((n) => n === 0) && (
                <Label>nothing new to merge</Label>
              )}
            </div>
            {report.warnings.map((warning) => (
              <p key={warning} className="mt-2 text-[12px]" style={{ color: 'var(--color-warn)' }}>
                {warning}
              </p>
            ))}
          </div>
        )}
      </Card>

      {/* The machine room: which build is running, what is stored, and the
          reference photos. Three cards once, all of them looked at rarely. */}
      <Card
        title="About & data"
        className="mt-3"
        collapsible
        summary={`${__BUILD_ID__} · ${
          counts === undefined ? '--' : `${counts.session} sessions`
        }`}
      >
        <div className="flex items-baseline justify-between gap-3">
          <Label>This version</Label>
          <span className="text-[13px] font-medium tabular-nums">{__BUILD_ID__}</span>
        </div>
        <p className="mt-2 text-[12px] leading-snug font-medium text-text-dim">
          Cached for offline use. When a new build is out, an &ldquo;Update available&rdquo;
          button appears at the top &mdash; tap it to load it.
        </p>

        <h3 className="label mt-4 mb-1 block">Stored data</h3>
        {counts === undefined ? (
          <Label>--</Label>
        ) : (
          <>
            {row('Exercises', String(counts.exercise))}
            {row('Sessions', String(counts.session))}
            {row('Set logs', String(counts.setLog))}
            {row('Body weight entries', String(counts.bodyWeight))}
            {row('Activity entries', String(counts.activity))}
            {row('Reference records', String(counts.freeDb))}
          </>
        )}

        <h3 className="label mt-4 mb-1 block">Descriptions and photos</h3>
        <p className="text-[13px] text-text-dim">
          Descriptions and photos for the {mappedIds().length} exercises mapped to
          free-exercise-db. Fetched once, stored locally, never needed at runtime.
        </p>

        <div className="mt-3 flex items-baseline justify-between gap-3">
          <Label>Cached records</Label>
          <span className="text-[14px] font-medium">
            {counts === undefined ? '--' : `${counts.freeDb} / ${mappedIds().length}`}
          </span>
        </div>

        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={enriching}
            onClick={() => void runEnrich()}
            className="h-11 flex-1 rounded-full bg-cta font-semibold text-bg disabled:bg-surface-2 disabled:text-text-faint"
          >
            {enriching ? 'Fetching…' : (counts?.freeDb ?? 0) > 0 ? 'Refresh' : 'Fetch now'}
          </button>
          {(counts?.freeDb ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => void clearFreeDb()}
              className="h-11 flex-1 rounded-full bg-surface-2 font-medium text-text-dim"
            >
              Clear cache
            </button>
          )}
        </div>

        {enrichError && (
          <p className="mt-3 text-[13px] font-medium" style={{ color: 'var(--color-rir-1)' }}>
            {enrichError} — every exercise still has its own cue.
          </p>
        )}

        {enrich && (
          <div className="mt-3 rounded-xl bg-surface-2 p-3">
            <p className="text-[13px] font-semibold">
              Stored {enrich.stored} of {enrich.requested} mapped records
            </p>
            <p className="mt-1 text-[12px] font-medium text-text-dim">
              {enrich.unmappedExercises} of {EXERCISES.length} exercises have no upstream
              match and fall back to their own cue.
            </p>
            {enrich.unknownIds.length > 0 && (
              <p className="mt-2 text-[12px] font-medium" style={{ color: 'var(--color-rir-1)' }}>
                Mapping bug — upstream has no record for: {enrich.unknownIds.join(', ')}
              </p>
            )}
          </div>
        )}
      </Card>
    </Screen>
  );
}
