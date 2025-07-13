const { MongoClient, ServerApiVersion } = require('mongodb');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const PORT = process.env.PORT || 5000;
dotenv.config();

const app = express();

// Middleware
app.use(cors());
app.use(express.json());



const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.xqfap2z.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {
    try {
        const db = client.db('techOrbit');
        const userCollection = db.collection('users');

        //Create User On Database
        app.post('/users', async (req, res) => {
            const email = req.body.email;
            const userExist = await userCollection.findOne({ email });

            if (userExist) {
                // Update last_log_in for existing user
                await userCollection.updateOne(
                    { email },
                    { $set: { last_log_in: new Date() } }
                );
                return res.status(200).json({ message: 'User exists. Login time updated.' });
            }

            // Create new user with last_log_in
            const user = {
                ...req.body,
                created_at: new Date(),
                last_log_in: new Date(),
                role: req.body.role || 'user' // set default role
            };

            const result = await userCollection.insertOne(user);
            res.status(201).json({ message: 'New user created', result });
        });



        //Verified users
        app.post('/users/verified', async (req, res) => {
            const { email, verifiedAt } = req.body;
            const result = await usersCollection.updateOne(
                { email },
                {
                    $set: {
                        isSubscribed: true,
                        verifiedAt: verifiedAt || new Date()
                    }
                }
            );
            res.send(result);
        });

        // Send a ping to confirm a successful connection
        await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {
    }
}
run().catch(console.dir);


// Test route
app.get('/', (req, res) => {
    res.send('TechOrbit API is running');
});


app.listen(PORT, () => {
    console.log(` Server is running on port ${PORT}`);
});