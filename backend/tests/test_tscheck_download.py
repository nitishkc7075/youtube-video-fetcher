def test_authorized_mp4_download_streams_nonempty(client):
    url = "https://filesamples.com/samples/video/mp4/sample_640x360.mp4"
    response = client.post("/download", json={"url": url, "filename": "tscheck-authorized.mp4"})
    assert response.status_code == 200, response.text[:300]
    assert response.headers["content-type"].startswith("video/")
    assert len(response.content) > 0
    assert "attachment" in response.headers.get("content-disposition", "")

def test_youtube_download_is_rejected(client):
    response = client.post("/download", json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "filename": "x.mp4"})
    assert response.status_code == 403, response.text[:300]
    assert "disabled" in response.json()["detail"].lower()
