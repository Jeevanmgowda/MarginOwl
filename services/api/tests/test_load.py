import asyncio

import httpx

from app.main import app


def test_many_requests_at_once_do_not_block_each_other(client):
    """Threads waiting for a connection used to stop the requests that held one, until all of them failed."""

    async def burst():
        transport = httpx.ASGITransport(app)
        async with httpx.AsyncClient(
            transport=transport, base_url=str(client.base_url), cookies=dict(client.cookies)
        ) as c:
            return await asyncio.gather(*(c.get("me") for _ in range(150)))

    assert {r.status_code for r in asyncio.run(asyncio.wait_for(burst(), 20))} == {200}
