def test_unavailable_youtube_returns_explicit_error(client):
    response = client.post("/fetch", json={"url": "https://www.youtube.com/watch?v=zzzzzzzzzzz"})
    assert response.status_code == 404, response.text[:300]
    detail = response.json()["detail"].lower()
    assert any(word in detail for word in ("unavailable", "private", "deleted", "restricted"))
