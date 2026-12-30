# Relatório de provas — Marketplace em Bitcoin testnet (compra, venda e resolução de conflitos)

- **Data da execução:** 2026-12-29T12:38:48.164Z → 2026-12-29T13:58:07.822Z
- **Rede Bitcoin:** Bitcoin testnet4 (used with the app configured via ?btcNetwork=testnet&btcApi=mempool.space/testnet4/api)
- **Explorer:** [https://mempool.space/testnet4](https://mempool.space/testnet4)
- **API Esplora usada pela app:** `https://mempool.space/testnet4/api`
- **Relay Nostr de testes:** `ws://127.0.0.1:7777` (relay local em memória, eventos assinados com chaves reais)
- **Versão da app:** v1.3.3 (ensaio executado sobre a base 1.3.2/22dd0c7 com a correção do parser Esplora incluída nesta versão)
- **Resultado global:** **PASSOU**
- **Snapshot final canónico:** bloco **169104** (`000000000e85703e2998a93a4bcc007f4bffb63d23d1b10dfabdd24407aad4ad`), capturado em 2026-12-29T13:58:07.822Z; todas as transações finais e preliminares confirmadas nesse snapshot.

## 1. Resumo executivo

O sistema foi exercitado de ponta a ponta em Bitcoin **testnet4**, com três identidades Nostr independentes (comprador, vendedor e árbitro) e três encomendas reais com contratos de escrow P2WSH 2-of-3 co-assinados pelos três participantes:

1. **Sem conflito (`ok`):** o comprador pagou, o vendedor marcou como entregue, o comprador assinou o PSBT de libertação e o vendedor co-assinou/finalizou a transação on-chain. O vendedor recebeu o valor, o árbitro recebeu a sua taxa e a transação foi confirmada.
2. **Com conflito — decisão de reembolso (`refund`):** o comprador abriu disputa por não entrega, enviou prova cifrada, o árbitro aceitou e decidiu `refund`; o comprador iniciou o PSBT de reembolso e o árbitro co-assinou/finalizou. O comprador recebeu o reembolso on-chain, o árbitro recebeu a taxa e a transação confirmou.
3. **Com conflito — decisão de libertação (`release`):** o vendedor marcou entrega, o comprador abriu disputa por produto materialmente diferente, o árbitro aceitou e decidiu `release`; o árbitro iniciou o PSBT de libertação e o comprador co-assinou/finalizou. O vendedor recebeu o valor on-chain.

O faucet de testnet4 foi usado para pedir **111,000 sats** para a carteira do comprador. No final, **69,500 sats** foram devolvidos ao endereço de retorno do faucet (`tb1qlj64u6fqutr0xue85kl55fx0gt4m4urun25p7q`): 3 sweeps finais confirmados (7,352 sats) mais 2 recuperações preliminares 2-of-3 confirmadas (62,148 sats), deixando **0 UTXOs** nas três carteiras derivadas.

## 2. Identidades e carteiras (testnet)

| Papel | npub / pubkey Nostr | Carteira Bitcoin determinística (tb1q) | Pubkey Bitcoin |
| --- | --- | --- | --- |
| buyer | `npub1uk4tcynr3nwps7ggyyv0lg5xdnmlv5gyktnpdckskznq7hpy7nrq74j0ea`<br>`e5aabc12638cdc1879082118ffa2866cf7f65104b2e616e2d0b0a60f5c24f4c6` | `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` | `02ea3e5e234a5e18685b559e14316a76cfb8a2a64e9dc2f51c093d3a454b52ae0c` |
| seller | `npub1kqcrca8clrjqrgdcgrfrjndll8pt6cdllxwzu6mqzkzae6p9f8ls6vs7kl`<br>`b0303c74f8f8e401a1b840d2394dbff9c2bd61bff99c2e6b601585dce82549ff` | `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` | `03e388f078b5dc9ac006c8b2903b9d3d5195b828dfb766edeaac30ddc2593eec96` |
| arbitrator | `npub1u47p07fcgy0u0n474h9jhxtdngz2dl63rck8p7u3dp5rpktqtp8szkyzf7`<br>`e57c17f938411fc7cebeadcb2b996d9a04a6ff511e2c70fb91686830d960584f` | `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` | `026ca4423de078a2b5f00e9a5819c15a05b8e19c8886887807a1b11f59e1e0bbb8` |

As carteiras e chaves Bitcoin foram derivadas localmente das chaves Nostr (secção 6.2 de `docs/MARKETPLACE.md`); a app confirmou que o endereço derivado no browser coincide com a derivação independente usada pelo script de teste. Nenhuma chave privada é incluída neste relatório ou nas evidências.

## 3. Loja, produtos e perfil de árbitro

- **Loja:** Testnet Proof Marketplace Store — endereço Nostr `30070:b0303c74f8f8e401a1b840d2394dbff9c2bd61bff99c2e6b601585dce82549ff:store-b0303c74f8f8e401`, evento kind 30070 `67d4fb468faa76613e70c80c141a9f775a82d8ba966591b65e8c1c8089914ebe`.
- **Produtos publicados:** 3 produtos a 5 USD cada (convertidos para sats pela taxa FX de fallback da app, 100.000 USD/BTC; CoinGecko foi bloqueado no browser para tornar o ensaio determinístico).
- **Árbitro:** perfil kind 30075 assinado, com chave Bitcoin testnet, endereço de pagamento e taxa fixa de 2.000 sats revelada antes do funding.

| Cenário | Produto | orderId | termsHash (SHA-256) | Total | Escrow (total + taxa árbitro) | Endereço escrow 2-of-3 |
| --- | --- | --- | --- | --- | --- | --- |
| ok (no-conflict) | Testnet Proof Coffee Beans | `ord_my8p047l_aa02bac82647f3dd` | `248597d241da5e557e0d52336c1ee4bd28097da7f2c9a0ebcfd0ddb2db6753bf` | 5,000 sats | 7,000 sats | `tb1qwf3m5a6nrk3ms82jvmy3hmvmyvjrr8d9eqcrr5yj3raw5wgycz6s9wegpl` |
| refund (conflict-refund) | Testnet Proof Refund Widget | `ord_my8p052r_a8e69d1640a8a469` | `167b4af32fd59b3a14e5c02a0fa135fc03e96351ba42ae85909493c60d6221a0` | 5,000 sats | 7,000 sats | `tb1q5fep757s862yqsgfp5vd4zgc57k0l7y76ayqzzmu9eltzsvrzw5suxp8wk` |
| release (conflict-release) | Testnet Proof Release Widget | `ord_my8p056f_ad20cc62571413f5` | `3ddbd89d09c84471bb7b644cc2c182c86108cf8f9e7385f07a9d7bb0b7692d94` | 5,000 sats | 7,000 sats | `tb1q4sqre3wvjxvsyw73a2jkml7v0xkz8ld5r3gxjt46pe4zzewurd3sefeupj` |

### 3.1 Contratos 2-of-3 (P2WSH multisig)

**ok — Testnet Proof Coffee Beans**

- `orderId`: `ord_my8p047l_aa02bac82647f3dd`
- `termsHash`: `248597d241da5e557e0d52336c1ee4bd28097da7f2c9a0ebcfd0ddb2db6753bf`
- Escrow P2WSH 2-of-3 testnet: `tb1qwf3m5a6nrk3ms82jvmy3hmvmyvjrr8d9eqcrr5yj3raw5wgycz6s9wegpl`
- Witness script: `5221033c659530b4765094d2a790bb4203fad5e72bc357e07f4e06d6ec7ee6c9310629210391518fa0a3ae51e0c526c36e520e112edf37f19048fdc808349588b1027f82d021026ca4423de078a2b5f00e9a5819c15a05b8e19c8886887807a1b11f59e1e0bbb853ae`
- Chaves (buyer / seller / arbitrator): `033c659530b4765094d2a790bb4203fad5e72bc357e07f4e06d6ec7ee6c9310629` / `0391518fa0a3ae51e0c526c36e520e112edf37f19048fdc808349588b1027f82d0` / `026ca4423de078a2b5f00e9a5819c15a05b8e19c8886887807a1b11f59e1e0bbb8`
- Endereços: reembolso comprador `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` · pagamento vendedor `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` · taxa árbitro `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s`
- Valores: escrow 7,000 sats = total 5,000 sats + taxa árbitro 2,000 sats; taxa mineiro orçamentada 2,500 sats; confirmações exigidas: 1
- Eventos de contrato kind-30073 co-assinados: vendedor `204a27a6a9dc87d30e654fc9891718d737eebaa52f84bf8c79f9d4a35302b7a5` · comprador `e9dd388155e3afd3bbf57c71ef732b4c921d989c73e8571fc4d1d1a5d90ee0cc` · árbitro `ec226a821fdde8f4948a80271872707195778d43a5b8b5c2afb6758467e21947`

**refund — Testnet Proof Refund Widget**

- `orderId`: `ord_my8p052r_a8e69d1640a8a469`
- `termsHash`: `167b4af32fd59b3a14e5c02a0fa135fc03e96351ba42ae85909493c60d6221a0`
- Escrow P2WSH 2-of-3 testnet: `tb1q5fep757s862yqsgfp5vd4zgc57k0l7y76ayqzzmu9eltzsvrzw5suxp8wk`
- Witness script: `522103623c60b68462d802b3c9154bce62c21968b03eb225a2299b9d27e4dd971b57e1210219c53ceaa7bc1994dc7f0ce1eb494d083211f08cf61a99c18fd36103209a008321026ca4423de078a2b5f00e9a5819c15a05b8e19c8886887807a1b11f59e1e0bbb853ae`
- Chaves (buyer / seller / arbitrator): `03623c60b68462d802b3c9154bce62c21968b03eb225a2299b9d27e4dd971b57e1` / `0219c53ceaa7bc1994dc7f0ce1eb494d083211f08cf61a99c18fd36103209a0083` / `026ca4423de078a2b5f00e9a5819c15a05b8e19c8886887807a1b11f59e1e0bbb8`
- Endereços: reembolso comprador `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` · pagamento vendedor `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` · taxa árbitro `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s`
- Valores: escrow 7,000 sats = total 5,000 sats + taxa árbitro 2,000 sats; taxa mineiro orçamentada 2,500 sats; confirmações exigidas: 1
- Eventos de contrato kind-30073 co-assinados: vendedor `17c1b0f9ffd323c16441a9874e9e8ee70888d42528621283eee1a8670645e509` · comprador `8e54bd1144a935eabe7a434dd2fdb85671cd581dd7758a08badc0b1b063f68ba` · árbitro `06ee63f56894abd094fcabac466ce8d6849ac6edf5e1f2f5c983df0c0619219b`

**release — Testnet Proof Release Widget**

- `orderId`: `ord_my8p056f_ad20cc62571413f5`
- `termsHash`: `3ddbd89d09c84471bb7b644cc2c182c86108cf8f9e7385f07a9d7bb0b7692d94`
- Escrow P2WSH 2-of-3 testnet: `tb1q4sqre3wvjxvsyw73a2jkml7v0xkz8ld5r3gxjt46pe4zzewurd3sefeupj`
- Witness script: `52210240c7b13c8452f534bcfa92c3ef864d5e1c6ff5bdda05c6c027ae04f784d3d28d21021c89aa5d45b3b968ac687c29a87c7289c475965bc94a9b976ef3c0dd722e68cb21026ca4423de078a2b5f00e9a5819c15a05b8e19c8886887807a1b11f59e1e0bbb853ae`
- Chaves (buyer / seller / arbitrator): `0240c7b13c8452f534bcfa92c3ef864d5e1c6ff5bdda05c6c027ae04f784d3d28d` / `021c89aa5d45b3b968ac687c29a87c7289c475965bc94a9b976ef3c0dd722e68cb` / `026ca4423de078a2b5f00e9a5819c15a05b8e19c8886887807a1b11f59e1e0bbb8`
- Endereços: reembolso comprador `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` · pagamento vendedor `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` · taxa árbitro `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s`
- Valores: escrow 7,000 sats = total 5,000 sats + taxa árbitro 2,000 sats; taxa mineiro orçamentada 2,500 sats; confirmações exigidas: 1
- Eventos de contrato kind-30073 co-assinados: vendedor `d2a8a2ec46c68c4f341809dbd3929b66c6e687da4cf44c7adfd365fb6b104281` · comprador `b75a09183c873daf1085b5cf4fead3c7079206c66be91b4d126c76219ec44d9c` · árbitro `08189eabff680527906269a1a132656dd0f0772f9204fa137e1f7d61f93108a8`

## 4. Financiamento da testnet e prova on-chain

### 4.1 Pedido ao faucet (testnet4)

- Fonte: https://bitcoinfaucet.uo1.net/ (altcha PoW, sem custódia; a página devolveu “Transaction ... placed into the sending queue”).
- Endereço de destino: `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0`
- Montante recebido: 111,000 sats (0.00111 BTC)
- Transação: [9a48f525f2ce4bc9e789617901ad8cbac675dda2d55dc11a2321d245db736bd2](https://mempool.space/testnet4/tx/9a48f525f2ce4bc9e789617901ad8cbac675dda2d55dc11a2321d245db736bd2) — confirmada no bloco **169082** (23 confirmações no momento da leitura), taxa 1,720 sats.
- Saídas da transação do faucet: `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` = 111,000 sats · `tb1q8kqr33frgnnxj0mh676r0fx4ae6zj0fdqqxa2r` = 10,920,400 sats · `tb1qfg8rq6um6zrxg4jdsk6wm0ev7hpvke57ye492a` = 4,759,101,611 sats

### 4.2 Funding das três escrows numa única transação Bitcoin

- Transação de funding: [cf44c2c07ae2650028a8bdf67050601632595d0b8c62bd034f07673f1bb18422](https://mempool.space/testnet4/tx/cf44c2c07ae2650028a8bdf67050601632595d0b8c62bd034f07673f1bb18422) — bloco **169091**, 14 confirmação(ões), taxa 4,000 sats, vsize 239 vB.
- Input(s): `1be7108195712a35ae0e25af2f02f809c156ab80aacfdf12bdde4a602675a76b`:0 = 27,852 sats.

| Saída | Cenário | Endereço escrow 2-of-3 | Montante |
| --- | --- | --- | --- |
| vout 0 | ok | `tb1qwf3m5a6nrk3ms82jvmy3hmvmyvjrr8d9eqcrr5yj3raw5wgycz6s9wegpl` | 7,000 sats |
| vout 1 | refund | `tb1q5fep757s862yqsgfp5vd4zgc57k0l7y76ayqzzmu9eltzsvrzw5suxp8wk` | 7,000 sats |
| vout 2 | release | `tb1q4sqre3wvjxvsyw73a2jkml7v0xkz8ld5r3gxjt46pe4zzewurd3sefeupj` | 7,000 sats |
| vout 3 | troco | `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` | 2,852 sats |

As três saídas de escrow pagam exatamente o `escrowAmountSats` de cada contrato co-assinado e foram verificadas contra o `scriptPubKey`/endereço derivado do witness script 2-of-3. O comprador publicou então a ação `funded` (kind 1074) após verificação on-chain.

### 4.3 Transações de liquidação (release/refund)

**Sem conflito — release ao vendedor** — [72a7a723d87a5f119c4021467b668cec0f16812d98e2f899cac9c805fd5d99ec](https://mempool.space/testnet4/tx/72a7a723d87a5f119c4021467b668cec0f16812d98e2f899cac9c805fd5d99ec)

- Bloco **169097**, 8 confirmação(ões), taxa mineiro 2,500 sats (esperada 2,500 sats), vsize 177 vB.
- Input: cf44c2c07ae2650028a8bdf67050601632595d0b8c62bd034f07673f1bb18422:0 (UTXO de escrow).
- Saídas: `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` = 2,500 sats · `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` = 2,000 sats
- Verificação: destino = `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` recebeu 2,500 sats (esperado 2,500 sats); árbitro `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` recebeu 2,000 sats (esperado 2,000 sats); taxa mineiro exata 2,500 sats.

**Conflito — reembolso ao comprador por arbitragem** — [04584b3c5c4417a763f3cc5fa8861dfbc6a0fd15525a6c70b42565f7dd76e991](https://mempool.space/testnet4/tx/04584b3c5c4417a763f3cc5fa8861dfbc6a0fd15525a6c70b42565f7dd76e991)

- Bloco **169097**, 8 confirmação(ões), taxa mineiro 2,500 sats (esperada 2,500 sats), vsize 177 vB.
- Input: cf44c2c07ae2650028a8bdf67050601632595d0b8c62bd034f07673f1bb18422:1 (UTXO de escrow).
- Saídas: `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` = 2,500 sats · `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` = 2,000 sats
- Verificação: destino = `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` recebeu 2,500 sats (esperado 2,500 sats); árbitro `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` recebeu 2,000 sats (esperado 2,000 sats); taxa mineiro exata 2,500 sats.

**Conflito — release ao vendedor por arbitragem** — [1ae562e8eb6dae7dd0d73e3364d790f024a3bb869c991a5e4d5d5cc45098fe10](https://mempool.space/testnet4/tx/1ae562e8eb6dae7dd0d73e3364d790f024a3bb869c991a5e4d5d5cc45098fe10)

- Bloco **169097**, 8 confirmação(ões), taxa mineiro 2,500 sats (esperada 2,500 sats), vsize 177 vB.
- Input: cf44c2c07ae2650028a8bdf67050601632595d0b8c62bd034f07673f1bb18422:2 (UTXO de escrow).
- Saídas: `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` = 2,500 sats · `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` = 2,000 sats
- Verificação: destino = `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` recebeu 2,500 sats (esperado 2,500 sats); árbitro `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` recebeu 2,000 sats (esperado 2,000 sats); taxa mineiro exata 2,500 sats.

## 5. Fluxos lógicos por cenário

### Sem conflito — `ord_my8p047l_aa02bac82647f3dd`

- Produto: **Testnet Proof Coffee Beans**; total 5,000 sats; escrow 7,000 sats; taxa árbitro 2,000 sats; termos imutáveis `248597d241da5e557e0d52336c1ee4bd28097da7f2c9a0ebcfd0ddb2db6753bf`.
- Ações kind-1074 no relay (ordem cronológica): `funded` → `funded` → `delivered` → `release-psbt` → `released`
- PSBT de liquidação iniciado por `e5aabc12638cdc1879082118ffa2866cf7f65104b2e616e2d0b0a60f5c24f4c6` e finalizado/co-assinado por `b0303c74f8f8e401a1b840d2394dbff9c2bd61bff99c2e6b601585dce82549ff` (participantes diferentes; assinaturas válidas verificadas pela app antes do broadcast).
- TX final: [72a7a723d87a5f119c4021467b668cec0f16812d98e2f899cac9c805fd5d99ec](https://mempool.space/testnet4/tx/72a7a723d87a5f119c4021467b668cec0f16812d98e2f899cac9c805fd5d99ec)
- Estado final rastreado on-chain: escrow buyer/seller = released/released; pagamento = **PAYMENT_RELEASED (pago ao vendedor)**; chainState = PAYMENT_RELEASED; depósito 14 conf.; liquidação release/refund confirmada.

### Conflito → arbitragem decide refund — `ord_my8p052r_a8e69d1640a8a469`

- Produto: **Testnet Proof Refund Widget**; total 5,000 sats; escrow 7,000 sats; taxa árbitro 2,000 sats; termos imutáveis `167b4af32fd59b3a14e5c02a0fa135fc03e96351ba42ae85909493c60d6221a0`.
- Ações kind-1074 no relay (ordem cronológica): `funded` → `funded` → `disputed` → `arbitration-accepted` → `arbitration-decision` → `refund-psbt` → `refunded`
- Disputa: `dsp_my8pj8nu_caaf869483dc`; razão pública: `not_delivered`; aberta por `e5aabc12638cdc1879082118ffa2866cf7f65104b2e616e2d0b0a60f5c24f4c6`; decisão do árbitro: **refund**; ator da decisão: `e57c17f938411fc7cebeadcb2b996d9a04a6ff511e2c70fb91686830d960584f`; hash da prova cifrada: `be7604de10f84a483d3eb5fee0b33fa32ae60ed487c9db10b5bfd3624a70604c`.
- Inbox de disputas: vendedor tem registo local = true; árbitro tem registo local = false.
- PSBT de liquidação iniciado por `e5aabc12638cdc1879082118ffa2866cf7f65104b2e616e2d0b0a60f5c24f4c6` e finalizado/co-assinado por `e57c17f938411fc7cebeadcb2b996d9a04a6ff511e2c70fb91686830d960584f` (participantes diferentes; assinaturas válidas verificadas pela app antes do broadcast).
- TX final: [04584b3c5c4417a763f3cc5fa8861dfbc6a0fd15525a6c70b42565f7dd76e991](https://mempool.space/testnet4/tx/04584b3c5c4417a763f3cc5fa8861dfbc6a0fd15525a6c70b42565f7dd76e991)
- Estado final rastreado on-chain: escrow buyer/seller = refunded/refunded; pagamento = **REFUNDED (reembolsado ao comprador)**; chainState = REFUNDED; depósito 14 conf.; liquidação release/refund confirmada.

### Conflito → arbitragem decide release — `ord_my8p056f_ad20cc62571413f5`

- Produto: **Testnet Proof Release Widget**; total 5,000 sats; escrow 7,000 sats; taxa árbitro 2,000 sats; termos imutáveis `3ddbd89d09c84471bb7b644cc2c182c86108cf8f9e7385f07a9d7bb0b7692d94`.
- Ações kind-1074 no relay (ordem cronológica): `funded` → `funded` → `delivered` → `disputed` → `arbitration-accepted` → `arbitration-decision` → `release-psbt` → `released`
- Disputa: `dsp_my8pj8ym_3462543bd4e6`; razão pública: `materially_different`; aberta por `e5aabc12638cdc1879082118ffa2866cf7f65104b2e616e2d0b0a60f5c24f4c6`; decisão do árbitro: **release**; ator da decisão: `e57c17f938411fc7cebeadcb2b996d9a04a6ff511e2c70fb91686830d960584f`; hash da prova cifrada: `fe7dd2e39f06781b0f82ca06e4f727ed0dd702c1d17fdda71fb1c1998670fa97`.
- PSBT de liquidação iniciado por `e57c17f938411fc7cebeadcb2b996d9a04a6ff511e2c70fb91686830d960584f` e finalizado/co-assinado por `e5aabc12638cdc1879082118ffa2866cf7f65104b2e616e2d0b0a60f5c24f4c6` (participantes diferentes; assinaturas válidas verificadas pela app antes do broadcast).
- TX final: [1ae562e8eb6dae7dd0d73e3364d790f024a3bb869c991a5e4d5d5cc45098fe10](https://mempool.space/testnet4/tx/1ae562e8eb6dae7dd0d73e3364d790f024a3bb869c991a5e4d5d5cc45098fe10)
- Estado final rastreado on-chain: escrow buyer/seller = released/released; pagamento = **PAYMENT_RELEASED (pago ao vendedor)**; chainState = PAYMENT_RELEASED; depósito 14 conf.; liquidação release/refund confirmada.

## 6. Devolução do BTC de testnet ao faucet

- Endereço de retorno indicado pelo faucet: `tb1qlj64u6fqutr0xue85kl55fx0gt4m4urun25p7q`.
- Foram construídas e assinadas localmente transações de varredura (sweep) de todas as UTXOs restantes das três carteiras derivadas, com taxa fixa de 3.000 sats cada.

| Carteira | Inputs | Total recebido | Devolvido ao faucet | Taxa | Transação | Bloco | UTXOs restantes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `tb1qamts5s0c7gaf4m2m5x55pvphatapdkh895pdz0` | 2 | 5,352 sats | 2,352 sats | 3,000 sats | [04b460aa98a6b7c2d89ec70dca994dcd7e8f9509d988f2769b5128bb2182d775](https://mempool.space/testnet4/tx/04b460aa98a6b7c2d89ec70dca994dcd7e8f9509d988f2769b5128bb2182d775) | 169100 | 0 |
| `tb1q8rcauh3v0esuc3rr0wgsm6gcwytjmrz7alr0nk` | 2 | 5,000 sats | 2,000 sats | 3,000 sats | [e1f482fd4c44216afd5d1a644a1597e29c6c84cbcbeedc1c601054e803f73d91](https://mempool.space/testnet4/tx/e1f482fd4c44216afd5d1a644a1597e29c6c84cbcbeedc1c601054e803f73d91) | 169100 | 0 |
| `tb1qw3jvpgr6rdv84htrgsg9pwxdsg3v34u5gh2e3s` | 3 | 6,000 sats | 3,000 sats | 3,000 sats | [e939f7a4a3f9b09a7ff4a7a514776ca53098209dd986182f1a0b4e96a67e4dfb](https://mempool.space/testnet4/tx/e939f7a4a3f9b09a7ff4a7a514776ca53098209dd986182f1a0b4e96a67e4dfb) | 169100 | 0 |

**Sweeps finais:** 7,352 sats devolvidos ao faucet, taxa de sweep total 9,000 sats. Todas as carteiras derivadas (comprador, vendedor, árbitro) ficaram com 0 UTXOs.

**Total devolvido ao faucet (incluindo ensaios/recuperações preliminares):** 69,500 sats (0.000695 BTC); taxas mineradas totais 41,500 sats.


### Transações preliminares (ensaios e recuperação 2-of-3)

O pedido ao faucet creditou 111,000 sats na carteira do comprador (tx 9a48f525…, bloco 169082). Durante a preparação do ensaio, o script de teste (não a aplicação) fez duas tentativas preliminares de funding antes da execução final: a primeira foi recuperada com uma transação 2-of-3 assinada por comprador + árbitro diretamente para o endereço de retorno do faucet; a segunda foi recuperada do mesmo modo, enquanto o troco voltou à carteira do comprador através de uma transação CPFP de fee-bump (os txs preliminares de fee baixo ficaram presos numa altura em que o minerador testnet4 só incluía ≥10 sat/vB). A execução final válida usou o troco restante de 27,852 sats como input do funding das três escrows definitivas. Contabilidade completa: 69,500 sats devolvidos ao faucet + 41,500 sats de taxas mineradas = 111,000 sats.

| Etapa | Transação | Entrada | Saída | Taxa | Bloco |
| --- | --- | --- | --- | --- | --- |
| Funding de ensaio #1 (3 escrows 2-of-3) | [6ed7d3d73c75e6da080b63f77ec38a2aa74c1dcc7dee66085adcfed1596ff537](https://mempool.space/testnet4/tx/6ed7d3d73c75e6da080b63f77ec38a2aa74c1dcc7dee66085adcfed1596ff537) | 9a48f525f2…736bd2:0 (111000 sats) | tb1qrn5ey0k0mftr8dptnxqc6u8jfweyrlyhygw54ejpgvcstttcazes7rlwg0 12356 sats + tb1q3lr6lq3p7p7u4mnmqmwyuqnegpvng8qwtpfsr7v5220vxnwvjkwq0p2czs 12356 sats + tb1q5kwcs89y3c5r2fpxd3nfs35czcs9yverxqq6lzssmj7sa3qk2ppskwq2yn 12356 sats + comprador 72932 sats | 1,000 sats | 169091 |
| Recuperação 2-of-3 do ensaio #1 → faucet | [3590fb6909415e29e23914275161223551aae71b031ff5ad056bac864edc23a6](https://mempool.space/testnet4/tx/3590fb6909415e29e23914275161223551aae71b031ff5ad056bac864edc23a6) | 6ed7d3d73c…6ff537:0 (12356 sats) + 6ed7d3d73c…6ff537:1 (12356 sats) + 6ed7d3d73c…6ff537:2 (12356 sats) | faucet return 31068 sats | 6,000 sats | 169091 |
| Funding de ensaio #2 | [584d04b2849bfb946f13a5f23873f4c5cf356bf156bea9ab2b714e8d91af3efe](https://mempool.space/testnet4/tx/584d04b2849bfb946f13a5f23873f4c5cf356bf156bea9ab2b714e8d91af3efe) | 6ed7d3d73c…6ff537:3 (72932 sats) | tb1qnvflz62fdq7tj6s7ppdv5a0uxz05lul4q5qna2axt73phk0hf0ss8fw6v5 12360 sats + tb1qpplf7upafa5mny89gkmsfwxvk5gmj422t7myks57zydzawgf3z7s55mq44 12360 sats + tb1q3up75wxae5msxyqk5a88g9tanzr05lapzc25tnp2zpfsf9clh00sujvlny 12360 sats + comprador 34852 sats | 1,000 sats | 169091 |
| CPFP fee-bump do funding de ensaio #2 | [1be7108195712a35ae0e25af2f02f809c156ab80aacfdf12bdde4a602675a76b](https://mempool.space/testnet4/tx/1be7108195712a35ae0e25af2f02f809c156ab80aacfdf12bdde4a602675a76b) | 584d04b284…af3efe:3 (34852 sats) | comprador 27852 sats | 7,000 sats | 169091 |
| Recuperação 2-of-3 do ensaio #2 → faucet | [5de148f24a0db6562f4d38b4ed63b4ba6237f6f77083c1e0622c178b99eb7314](https://mempool.space/testnet4/tx/5de148f24a0db6562f4d38b4ed63b4ba6237f6f77083c1e0622c178b99eb7314) | 584d04b284…af3efe:0 (12360 sats) + 584d04b284…af3efe:1 (12360 sats) + 584d04b284…af3efe:2 (12360 sats) | faucet return 31080 sats | 6,000 sats | 169091 |

## 7. Prova Nostr e privacidade

- Eventos guardados no relay: **43** — distribuição por kind: kind 4: 11, kind 1074: 20, kind 30070: 1, kind 30073: 9, kind 30075: 1, kind 30078: 1.
- Contratos kind-30073: 9 eventos (3 participantes × 3 encomendas).
- Ações kind-1074: 20 eventos; por encomenda (ordem cronológica): ok: funded→funded→delivered→release-psbt→released · refund: funded→funded→disputed→arbitration-accepted→arbitration-decision→refund-psbt→refunded · release: funded→funded→delivered→disputed→arbitration-accepted→arbitration-decision→release-psbt→released.
- DMs cifradas kind-4: 11.
- **Privacidade:** nenhum endereço de envio nem prova de disputa apareceu em eventos públicos (32 eventos públicos verificados); nenhum texto simples de encomenda/evidência nas DMs cifradas (11 DMs verificadas).

## 8. Observações / limitações encontradas

- **Reorganizações da testnet4:** a testnet4 sofreu reorgs durante o ensaio (o mesmo bloco 169096/169097 foi observado com hashes diferentes). O `paymentTracker` recusou confirmar enquanto a transação estava órfã e só passou a `PAYMENT_RELEASED`/`REFUNDED` depois de a liquidação voltar a confirmar na cadeia canónica; o snapshot final foi recolhido no bloco 169104 com 8 confirmações nas liquidações (bloco 169097) e 14 no funding (bloco 169091). Isto prova o comportamento chain-authoritative perante reorgs, ainda que tenha alongado a execução.
- **UTXO de funding reutilizado por troco:** a execução final usou o troco de 27.852 sats da tentativa preliminar (ver secção 6); o funding das três escrows final é uma única transação `cf44c2c0…` com 3 saídas P2WSH e troco.
- **Bug corrigido durante o ensaio (parser Esplora):** a resposta real de `/tx/:txid` do mempool.space/Blockstream não inclui o campo índice `vout` em cada saída; o parser em `src/lib/bitcoinProvider.ts` descartava essas saídas e a verificação de depósitos falhava contra a API real. Corrigido para usar a posição do array como índice (mantendo suporte a índice explícito), com teste de regressão em `tests/unit/marketplace-v2.test.ts`.
- **arbitrator-dispute-inbox-missing-order-snapshot** (medium): disputeService.forOrder(orderId) on the arbitrator is null after buyer disputes.open() and receives role-addressed DMs; encrypted dispute inbox cannot materialize because the order snapshot DM is only delivered to the buyer and seller. Escrow protocol actions still work. (orderId `ord_my8p052r_a8e69d1640a8a469`)
- **duplicate-funded-actions-race** (low): Buyer explicit escrow.confirmFunding racing paymentTracker auto-confirm caused extra kind-1074 funded actions (one duplicate per order) on the relay. The deterministic escrow state fold tolerated them; no funds/state were affected.

## 9. Testes automatizados do repositório

- `npm run typecheck`: **passou** (exit 0).
- `npm test`: **309 testes em 34 ficheiros passaram**.
- Playwright E2E relevantes:   4 passed (13.8s).
- Execução ao vivo: script Playwright com Chromium headless, relay Nostr local e API Esplora testnet4 real; todos os passos e IDs acima foram recolhidos do DOM/API da aplicação e verificados independentemente contra a API Esplora.

## 10. Ficheiros de evidência

- `docs/testnet-proof/evidence.json` — evidência bruta completa (identidades públicas, contratos, snapshots, ações, transações, proofs on-chain, respostas Esplora).
- `docs/testnet-proof/report.md` — este relatório.

