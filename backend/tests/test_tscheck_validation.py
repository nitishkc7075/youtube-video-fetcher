def test_invalid_url_returns_meaningful_validation_error(client):
    response = client.post("/fetch", json={"url": "not-a-url"})
    assert response.status_code == 400, response.text[:300]
    assert "valid" in response.json()["detail"].lower() or "https" in response.json()["detail"].lower()
