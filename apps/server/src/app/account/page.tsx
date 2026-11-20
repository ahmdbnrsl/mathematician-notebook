export default function CloudAccountPage() {
  return (
    <main style={{ maxWidth: '640px' }}>
      <h1>Cloud Account Session</h1>
      <p>
        Authentication finished on the cloud API. Return to your local notebook tab (
        <code>http://127.0.0.1:5173</code>) and open <strong>Account</strong> to verify your
        signed-in profile.
      </p>
      <p>
        API verification endpoint: <a href="/api/v1/me">/api/v1/me</a>
      </p>
    </main>
  );
}
