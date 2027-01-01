// Configures the Worker and D1 binding. Access policy and OAuth grants are managed separately.

// A deploy removes Worker vars that the config omits, so a missing Access setting must stop the build here.
// The opt-in values keep the Worker fail-closed (503); they exist only for local builds and tests.
const buildWithoutAccess = process.env.POLYLINEDB_BUILD_WITHOUT_ACCESS === '1';

function required(name: string, unconfigured: string, rejected: readonly string[] = []): string {
  if (buildWithoutAccess) return unconfigured;
  const value = process.env[name];
  // Never put the value in the message: the build log can reach CI output.
  if (value === undefined || value.trim() === '' || rejected.includes(value.replace(/\s/g, ''))) {
    throw new Error(`${name} is missing or empty. Set it before building the Worker. `
      + 'Set POLYLINEDB_BUILD_WITHOUT_ACCESS=1 only for a local build that must refuse every request.');
  }
  return value;
}

// Setting neither leaves existing installations unchanged. Upload credentials
// are runtime secrets and never part of the generated configuration.
const bucket = process.env.POLYLINEDB_IMAGE_BUCKET;
const images = bucket ? {
  IMAGES: { type: 'r2', name: bucket },
  IMAGE_BUCKET: { type: 'text', value: bucket },
  IMAGE_ACCOUNT: { type: 'text', value: required('POLYLINEDB_IMAGE_ACCOUNT', '') },
} : {};

export default {
  worker: {
    name: process.env.POLYLINEDB_WORKER_NAME ?? 'polylinedb',
    entrypoint: "./src/service/index.ts",
    compatibilityDate: '2026-09-25',
    previewUrls: false,
    observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },
    // The two dispatch secrets are runtime Worker secrets and must not be added as text bindings.
    env: {
      ...images,
      DB: { type: 'd1', name: process.env.POLYLINEDB_D1_NAME ?? 'polylinedb' },
      ACCESS_TEAM_DOMAIN: { type: 'text', value: required('POLYLINEDB_ACCESS_TEAM_DOMAIN', '') },
      ACCESS_AUD: { type: 'text', value: required('POLYLINEDB_ACCESS_AUD', '') },
      ACCESS_ACTORS: { type: 'text', value: required('POLYLINEDB_ACCESS_ACTORS', '[]', ['[]']) },
      PUBLIC_RELEASE_REPOSITORIES: { type: 'text', value: process.env.POLYLINEDB_PUBLIC_RELEASE_REPOSITORIES ?? '' },
      PUBLIC_PULL_PROJECT: { type: 'text', value: process.env.POLYLINEDB_PUBLIC_PULL_PROJECT ?? '' },
      PUBLIC_TARGET_METRICS: { type: 'text', value: process.env.POLYLINEDB_PUBLIC_TARGET_METRICS ?? '' },
      PUBLIC_PULL_REPOSITORIES: { type: 'text', value: process.env.POLYLINEDB_PUBLIC_PULL_REPOSITORIES ?? '' },
      // The launch address and token are Worker secrets, as the dispatch ones. This names the one project whose board shows the buttons.
      LAUNCH_PROJECT: { type: 'text', value: process.env.POLYLINEDB_LAUNCH_PROJECT ?? '' },
      ALLOWED_ORIGINS: { type: 'text', value: required('POLYLINEDB_ALLOWED_ORIGINS', '[]') },
    },
  },
};
