def test_authorized_mp4_is_verified(client):
    url = "https://filesamples.com/samples/video/mp4/sample_640x360.mp4"
    response = client.post("/fetch", json={"url": url})
    assert response.status_code == 200, response.text[:300]
    body = response.json()
    assert body["source_kind"] == "authorized_direct"
    assert body["content_type"].startswith("video/")
    assert body["filename"].endswith(".mp4")
