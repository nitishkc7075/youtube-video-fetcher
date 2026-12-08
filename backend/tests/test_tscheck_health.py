def test_health_reports_allowlist_and_metadata_mode(client):
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert "oEmbed" in body["metadata_mode"]
    assert "filesamples.com" in body["authorized_media_hosts"]
