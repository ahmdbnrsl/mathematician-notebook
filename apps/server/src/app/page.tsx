export default function HomePage() {
  return (
    <main style={{ maxWidth: '640px' }}>
      <h1>Mathematical Research Notebook — Cloud API</h1>
      <p>
        This service is the independent, optional cloud API foundation (<code>CLOUD-00A</code>).
        Local notebook editing and mathematical execution remain on the user&apos;s device.
      </p>
      <p>
        Health check endpoint: <a href="/api/v1/health">/api/v1/health</a>
      </p>
    </main>
  );
}
