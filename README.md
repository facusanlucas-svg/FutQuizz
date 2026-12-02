# FutQuiz ⚽

Quiz de fútbol en HTML, CSS y JavaScript, con modo online 1v1 por WebSockets.

## Antes que nada

Si te llegó en un .zip, **extraelo primero** (clic derecho → "Extraer todo"). Si abrís `index.html` desde adentro del zip, Windows saca solo ese archivo y se ve sin estilos.

¿Querés solo abrirlo y jugar? Abrí `FutQuiz.html`: es todo en un archivo y anda aunque lo abras desde cualquier lado.

## Cómo correrlo

Necesitás Node 18 o más nuevo.

```bash
npm install
npm start
```

Abrí http://localhost:3000. Para probar el online en la misma compu, abrí dos pestañas (una de ellas en incógnito para que sean dos jugadores distintos).
Para jugar desde el celular, conectalo al mismo WiFi que la compu y entrá a la dirección que muestra la consola al arrancar (algo como `http://192.168.0.10:3000`). Si no carga, puede ser el firewall de Windows: hay que permitir Node en redes privadas.

El diseño se adapta solo a compu, tablet y celular. Para jugar con alguien que no esté en tu WiFi hay que subirlo a un hosting que soporte Node y WebSockets (Render, Railway, Fly.io).

### Si lo abrís con doble clic o con Live Server

Se ve bien igual y funcionan los quizzes y el creador (lo que crees se guarda en ese navegador). Para el online tiene que estar corriendo `npm start`: la página se conecta sola a `localhost:3000`.

## Qué tiene

- **Quizzes**: Retro, Actualidad, Barça, Real Madrid, Balones de Oro, Mundiales, Selección Argentina y Mezcla. Jugás solo: 10 preguntas, 15 segundos cada una.
- **Crear quiz**: armás tu propio quiz (mínimo 3 preguntas, cada una con la correcta y 3 incorrectas). Se guarda en `data/custom-quizzes.json`, aparece en la página principal y se puede usar en el online.
- **Online 1v1**: creás una sala y pasás el código o el link, o buscás un rival al azar.
  - Turnos alternados, 3 vidas cada uno (configurable a 1 o 5).
  - En tu turno elegís: responder una pregunta del quiz o **hacerle vos una pregunta al rival**.
  - Si el rival erra tu pregunta, pierde una vida.
  - Si reclama que tu respuesta está mal y lo reconocés, perdés vos la vida y además tu próximo turno. Si no lo reconocés, la pregunta se anula (cada jugador tiene 2 reclamos por partida).
  - Tu pregunta puede ser multiple choice (completás las 3 incorrectas) o de respuesta libre. En la libre se aceptan errores de tipeo chicos, no importan las tildes ni las mayúsculas, alcanza con el apellido y podés poner alternativas con `/` (ej: `Kempes / Mario Kempes`).
  - Si se corta la conexión tenés 30 segundos para volver sin perder la partida.

## Árbitro con Google (reclamos)

Cuando alguien reclama una pregunta propia, el servidor le pide a Gemini que lo busque en Google y decida:

- Si la pregunta no es de fútbol o tiene más de una respuesta posible → pierde una vida el que la hizo.
- Si la respuesta del que preguntó estaba mal → pierde una vida y su próximo turno.
- Si estaba bien → pierde una vida el que reclamó (si las dos respuestas valen, nadie pierde).

Para activarlo hace falta una clave gratis de Gemini (https://aistudio.google.com/apikey) en la variable de entorno `GEMINI_API_KEY`. En Render: Environment → Add Environment Variable. Opcional: `GEMINI_MODEL` para elegir el modelo (por defecto `gemini-2.5-flash`).
Lo que decide Google es final: ningún jugador puede cambiarlo. Si Google no deja buscar (por ejemplo, porque la clave no tiene cupo de búsqueda), Gemini decide igual con lo que sabe y se avisa. Si no hay clave o Google no responde, la pregunta se anula y nadie pierde vida.

## Estructura

```
server.js            servidor (Express + WebSocket con la librería ws) y toda la lógica de la partida
public/quizzes.js    banco de preguntas (para agregar preguntas: { q, ok, bad: [3 incorrectas] })
data/custom-quizzes.json  quizzes creados por los usuarios
public/index.html    página
public/style.css     estilos
public/app.js        cliente (WebSocket nativo del navegador, sin librerías)
FutQuiz.html         versión en un solo archivo (se genera con: node build-single.js)
test/judge.js        prueba del árbitro (server con JUDGE_MOCK=1)
test/e2e.js          prueba de una partida online completa (con el server prendido: node test/e2e.js)
```
